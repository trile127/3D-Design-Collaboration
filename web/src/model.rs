use serde::Deserialize;

#[derive(PartialEq, Copy, Clone)]
pub enum Panel {
    Viewport,
    Layers,
    Inspector,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Object {
    pub id: String,
    pub group: String,
    pub name: String,
    pub kind: String,
    pub position: [f32; 3],
    pub rotation: [f32; 3],
    pub scale: [f32; 3],
    pub color: String,
    pub roughness: f32,
    pub metalness: f32,
    pub hidden: bool,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Peer {
    pub name: String,
    pub color: String,
    pub role: String,
    pub selection: String,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Model {
    pub title: String,
    pub status: String,
    pub items: Vec<Object>,
    pub peers: Vec<Peer>,
    pub selected: String,
    pub tool: String,
    pub snap: bool,
    pub grid: bool,
    pub wire: bool,
    pub undo: bool,
    pub redo: bool,
    pub log: Vec<String>,
    pub revision: usize,
    pub review: bool,
}
impl Model {
    pub fn read() -> Self {
        serde_json::from_str(&crate::read_state()).expect("typed scene state")
    }
    pub fn selected(&self) -> Option<&Object> {
        self.items.iter().find(|item| item.id == self.selected)
    }
    pub fn rows<'a>(&'a self, collapsed: &[String]) -> Vec<Row<'a>> {
        let mut rows = vec![];
        let mut seen = vec![];
        for item in &self.items {
            let group = &item.group;
            if seen.contains(&group) {
                continue;
            }
            seen.push(group);
            rows.push(Row::Group(group));
            if !collapsed.contains(group) {
                rows.extend(
                    self.items
                        .iter()
                        .filter(|o| o.group == *group)
                        .map(Row::Item),
                );
            }
        }
        rows
    }
}
pub enum Row<'a> {
    Group(&'a str),
    Item(&'a Object),
}
