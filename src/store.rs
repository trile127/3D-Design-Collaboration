//! SurrealDB JSON-RPC. Only constant SQL is executed; values are bound separately.
use crate::wire::Record;
use reqwest::Client;
use serde_json::{Value, json};
use std::{env, time::Duration};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Clone)]
pub struct Store {
    client: Client,
    url: String,
    user: String,
    password: String,
}

impl Store {
    pub fn new() -> Self {
        Self {
            client: Client::builder()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap(),
            url: env::var("DB_URL").expect("set DB_URL") + "/rpc",
            user: env::var("DB_USER").expect("set DB_USER"),
            password: env::var("DB_PASSWORD").expect("set DB_PASSWORD"),
        }
    }

    async fn query(&self, sql: &str, args: Value) -> Result<Value> {
        let reply: Value = self
            .client
            .post(&self.url)
            .basic_auth(&self.user, Some(&self.password))
            .header("surreal-ns", "nexus")
            .header("surreal-db", "boards")
            .header("accept", "application/json")
            .json(&json!({"id":1,"method":"query","params":[sql,args]}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let row = &reply["result"][0];
        if row["status"] != "OK" {
            return Err(format!(
                "database query failed: {}",
                reply.get("error").unwrap_or(&row["result"])
            )
            .into());
        }
        Ok(row["result"].clone())
    }

    pub async fn init(&self) -> Result<()> {
        self.query(
            "DEFINE INDEX IF NOT EXISTS room_seq ON board_event FIELDS room, seq UNIQUE",
            json!({}),
        )
        .await?;
        self.query(
            "DEFINE INDEX IF NOT EXISTS motion_seq ON animation_event FIELDS room, seq UNIQUE",
            json!({}),
        )
        .await?;
        Ok(())
    }

    pub async fn animation(&self, room: &str) -> Result<Vec<crate::motion::Revision>> {
        let rows = self
            .query(
                "SELECT seq, payload FROM animation_event WHERE room = $room ORDER BY seq ASC",
                json!({"room":room}),
            )
            .await?;
        let mut log = Vec::new();
        for row in rows.as_array().ok_or("invalid animation history")? {
            let entry: crate::motion::Revision =
                serde_json::from_str(row["payload"].as_str().ok_or("invalid animation data")?)?;
            if entry.rev != log.len() as u64 + 1 || row["seq"] != entry.rev {
                return Err("missing animation revision".into());
            }
            log.push(entry);
        }
        Ok(log)
    }
    pub async fn save_animation(&self, room: &str, entry: &crate::motion::Revision) -> Result<()> {
        self.query(
            "CREATE animation_event SET room = $room, seq = $seq, payload = $payload RETURN NONE",
            json!({"room":room,"seq":entry.rev,"payload":serde_json::to_string(entry)?}),
        )
        .await?;
        Ok(())
    }
    pub async fn suggestions(&self, room: &str) -> Result<Vec<crate::wire::Edit>> {
        let result = self
            .query(
                "SELECT VALUE edit FROM scene_proposal WHERE room = $room",
                json!({"room":room}),
            )
            .await?;
        Ok(serde_json::from_value(result)?)
    }
    pub async fn propose(&self, room: &str, edit: &crate::wire::Edit) -> Result<()> {
        self.query(
            "CREATE type::thing('scene_proposal', $key) SET room = $room, edit = $edit RETURN NONE",
            json!({"key":format!("{room}-{}",edit.id),"room":room,"edit":edit}),
        )
        .await?;
        Ok(())
    }
    pub async fn dismiss(&self, room: &str, id: &str) -> Result<()> {
        self.query(
            "DELETE type::thing('scene_proposal', $key) RETURN NONE",
            json!({"key":format!("{room}-{id}")}),
        )
        .await?;
        Ok(())
    }

    pub async fn ping(&self) -> bool {
        matches!(
            self.query("RETURN true", json!({})).await,
            Ok(Value::Bool(true))
        )
    }

    pub async fn checkpoint(&self, room: &str, rows: &[Record]) -> Result<()> {
        // Replace the latest checkpoint. Keep every edit in the history table.
        let payload = serde_json::to_string(rows)?;
        self.query("UPSERT type::thing('scene_checkpoint', $room) SET payload = $payload, through = $seq RETURN NONE",
           json!({"room":room,"payload":payload,"seq":rows.last().unwrap().seq})).await?;
        Ok(())
    }

    pub async fn seed(&self, room: &str) -> Result<Vec<Record>> {
        let row = self
            .query(
                "SELECT through, payload FROM type::thing('scene_checkpoint', $room)",
                json!({"room":room}),
            )
            .await?;
        let Some(data) = row[0]["payload"].as_str() else {
            return Ok(vec![]);
        };
        let records: Vec<Record> = serde_json::from_str(data)?;
        if records.last().map(|r| r.seq) != row[0]["through"].as_u64()
            || records.iter().any(|r| r.edit.is_none())
            || records.windows(2).any(|w| w[0].seq >= w[1].seq)
        {
            return Err("invalid checkpoint".into());
        }
        Ok(records)
    }

    pub async fn lookup(&self, room: &str, id: &str) -> Result<Option<Record>> {
        let rows = self
            .query(
                "SELECT seq, edit, time FROM type::thing('board_event', $key)",
                json!({"key":format!("{room}-{id}")}),
            )
            .await?;
        Ok(serde_json::from_value::<Vec<Record>>(rows)?.pop())
    }

    pub async fn load(
        &self,
        room: &str,
        after: u64,
        through: u64,
        summary: bool,
    ) -> Result<Vec<Record>> {
        let sql = if summary {
            "SELECT seq, time, edit.id AS edit.id, edit.author AS edit.author, edit.label AS edit.label, IF edit.update = '' THEN '' ELSE 'change' END AS edit.update FROM board_event WHERE room = $room AND seq > $after AND seq <= $through ORDER BY seq ASC"
        } else {
            "SELECT seq, edit, time FROM board_event WHERE room = $room AND seq > $after AND seq <= $through ORDER BY seq ASC"
        };
        let rows = self
            .query(sql, json!({"room":room,"after":after,"through":through}))
            .await?;
        Ok(serde_json::from_value(rows)?)
    }

    pub async fn append(&self, room: &str, record: &Record) -> Result<()> {
        let mut data = serde_json::to_value(record)?;
        data["room"] = json!(room);
        // The record id also prevents a second insert after a lost HTTP response.
        let key = format!("{}-{}", room, record.edit.as_ref().unwrap().id);
        self.query(
            "CREATE ONLY type::thing('board_event', $key) CONTENT $data",
            json!({"key":key,"data":data}),
        )
        .await?;
        Ok(())
    }
}
