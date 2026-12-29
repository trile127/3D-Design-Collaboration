//! All scene changes, including agent edits, pass through one room-local gate.
//! The opaque edit UUID is also the version token. Unlike a counter, a rejected
//! offline branch can never accidentally match the next accepted version.
use crate::wire::{Claim, Conflict, Edit, Lease, Record, event::Kind as Out};
use serde::Deserialize;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

pub const MAX_CHANGE: usize = 384 * 1024;

#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Mesh {
    pub vertices: Vec<f64>,
    pub indices: Vec<u32>,
    // Per face corner, so vertices shared across a UV seam keep both coordinates.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub uvs: Vec<f32>,
}

impl Mesh {
    pub(crate) fn valid(&self) -> bool {
        if !self.uvs.is_empty()
            && (self.uvs.len() != self.indices.len() * 2
                || self.uvs.iter().any(|v| !v.is_finite() || v.abs() > 10000.0))
        {
            return false;
        }
        (9..=4096 * 3).contains(&self.vertices.len())
            && self.vertices.len() % 3 == 0
            && (3..=8192 * 3).contains(&self.indices.len())
            && self.indices.len() % 3 == 0
            && self.vertices.iter().all(|v| v.abs() <= 10000.)
            && self
                .indices
                .iter()
                .all(|&i| (i as usize) < self.vertices.len() / 3)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Object {
    name: String,
    kind: String,
    group: String,
    position: [f64; 3],
    rotation: [f64; 3],
    scale: [f64; 3],
    color: String,
    roughness: f64,
    metalness: f64,
    hidden: bool,
    mesh: Option<Mesh>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    target: String,
    base: String,
    object: Option<Object>,
}
fn target_ok(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
pub(crate) fn valid_object(value: &serde_json::Value) -> bool {
    serde_json::from_value::<Object>(value.clone()).is_ok_and(|o| valid(&o))
}
fn valid(o: &Object) -> bool {
    let _ = o.hidden;
    match (&*o.kind, &o.mesh) {
        ("mesh", Some(m)) if m.valid() => (),
        ("mesh", _) | (_, Some(_)) => return false,
        _ => (),
    }
    matches!(
        o.kind.as_str(),
        "mesh"
            | "box"
            | "sphere"
            | "cylinder"
            | "cone"
            | "torus"
            | "plane"
            | "rock"
            | "taper"
            | "pine"
            | "roof"
            | "disc"
            | "beam"
    ) && !o.name.trim().is_empty()
        && o.name.len() <= 128
        && o.group.len() <= 96
        && o.color.len() == 7
        && o.color.starts_with('#')
        && o.color[1..].bytes().all(|b| b.is_ascii_hexdigit())
        && (0.0..=1.).contains(&o.roughness)
        && (0.0..=1.).contains(&o.metalness)
        && o.position
            .iter()
            .chain(o.rotation.iter())
            .all(|v| v.abs() <= 10000.)
        && o.scale.iter().all(|v| (0.001..=1000.).contains(v))
}

#[derive(Default)]
pub struct Guard {
    versions: HashMap<String, String>,
    leases: HashMap<String, (String, Instant)>,
}
impl Guard {
    pub fn restore(history: &[Record]) -> Self {
        let mut state = Self::default();
        for edit in history.iter().filter_map(|r| r.edit.as_ref()) {
            if let Ok(c) = serde_json::from_str::<Change>(&edit.update) {
                state.record(c.target, &edit.id);
            }
        }
        state
    }
    pub fn record(&mut self, target: String, id: &str) {
        if !target.is_empty() {
            self.versions.insert(target, id.to_owned());
        }
    }
    pub fn leases(&self) -> Vec<Lease> {
        self.leases
            .iter()
            .filter_map(|(target, (owner, end))| {
                let ttl = end.saturating_duration_since(Instant::now()).as_millis() as u64;
                (ttl > 0).then(|| Lease {
                    target: target.clone(),
                    owner: owner.clone(),
                    ttl,
                })
            })
            .collect()
    }
    pub fn owner(&self, target: &str) -> Option<&str> {
        self.leases
            .get(target)
            .filter(|(_, t)| *t > Instant::now())
            .map(|(s, _)| s.as_str())
    }
    pub fn release(&mut self, session: &str) -> Vec<Lease> {
        let mut events = vec![];
        self.leases.retain(|target, (id, t)| {
            if id == session {
                events.push(Lease {
                    target: target.clone(),
                    ..Lease::default()
                });
            }
            id != session && *t > Instant::now()
        });
        events
    }
    pub fn claim(&mut self, request: Claim, session: &str) -> Result<Vec<Lease>, Out> {
        let target = request.target;
        if !target_ok(&target) {
            return Err(denied("", &target, "Invalid target", ""));
        }
        if let Some(owner) = self.owner(&target).filter(|o| *o != session) {
            return Err(denied("", &target, "Object busy", owner));
        }
        let mut events = vec![];
        if request.release {
            if self.leases.remove(&target).is_some() {
                events.push(Lease {
                    target,
                    ..Lease::default()
                });
            }
        } else {
            if self.owner(&target) != Some(session) {
                events = self.release(session);
            }
            self.leases.insert(
                target.clone(),
                (session.into(), Instant::now() + Duration::from_secs(8)),
            );
            events.push(Lease {
                target,
                owner: session.into(),
                ttl: 8000,
            });
        }
        Ok(events)
    }
    pub fn check(&self, edit: &Edit, session: &str) -> Result<String, Out> {
        if edit.update.is_empty() && !edit.label.is_empty() {
            return Ok(String::new());
        }
        let Ok(c) = serde_json::from_str::<Change>(&edit.update) else {
            return Err(denied(&edit.id, "", "Invalid change", ""));
        };
        if !target_ok(&c.target) || c.object.as_ref().is_some_and(|o| !valid(o)) {
            return Err(denied(&edit.id, &c.target, "Invalid object", ""));
        }
        if let Some(owner) = self.owner(&c.target).filter(|o| *o != session) {
            return Err(denied(&edit.id, &c.target, "Object busy", owner));
        }
        if self
            .versions
            .get(&c.target)
            .map(String::as_str)
            .unwrap_or("")
            != c.base
        {
            return Err(denied(&edit.id, &c.target, "A newer edit was saved", ""));
        }
        Ok(c.target)
    }
}
fn denied(id: &str, target: &str, reason: &str, owner: &str) -> Out {
    Out::Conflict(Conflict {
        id: id.into(),
        target: target.into(),
        reason: reason.into(),
        owner: owner.into(),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn edit(target: &str, base: &str) -> Edit {
        Edit {
            id: "incoming".into(),
            update: serde_json::json!({"target":target,"base":base,"object":null}).to_string(),
            ..Default::default()
        }
    }
    #[test]
    fn two_editors_and_a_stale_branch() {
        let mut s = Guard::default();
        let claim = Claim {
            target: "hull".into(),
            release: false,
        };
        s.claim(claim.clone(), "alice").unwrap();
        assert!(s.claim(claim, "agent").is_err());
        assert!(s.check(&edit("hull", ""), "agent").is_err());
        assert!(s.check(&edit("wing", ""), "agent").is_ok());
        s.record("hull".into(), "rev-a");
        s.release("alice");
        assert!(s.check(&edit("hull", ""), "agent").is_err());
        assert!(s.check(&edit("hull", "rev-a"), "agent").is_ok());
        s.leases.insert(
            "wing".into(),
            ("alice".into(), Instant::now() - Duration::from_secs(1)),
        );
        assert!(s.check(&edit("wing", ""), "agent").is_ok());
    }
    #[test]
    fn validates_triangle_buffers() {
        let mut mesh = Mesh {
            vertices: vec![0.; 9],
            indices: vec![0, 1, 2],
            uvs: vec![],
        };
        assert!(mesh.valid());
        mesh.indices[2] = 3;
        assert!(!mesh.valid());
        mesh.indices[2] = 2;
        mesh.vertices[1] = f64::NAN;
        assert!(!mesh.valid());
        mesh.vertices = vec![0.; 4097 * 3];
        assert!(!mesh.valid());
    }
}
