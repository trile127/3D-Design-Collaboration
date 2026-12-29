//! Closed list of studio tools. The desktop server's exec/file tools and
//! arbitrary Blender property paths are deliberately absent.
use super::{ASSETS, Action, Edit, LazyLock, Result, Scene, Value, json, mesh};
use crate::scene::{MAX_CHANGE, valid_object};
use uuid::Uuid;

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false}})
}
fn extend(mut a: Value, b: Value) -> Value {
    a.as_object_mut()
        .unwrap()
        .extend(b.as_object().unwrap().clone());
    a
}
fn vector(n: usize) -> Value {
    json!({"type":"array","items":{"type":"number"},"minItems":n,"maxItems":n})
}

pub(super) static CATALOG: LazyLock<Vec<Value>> = LazyLock::new(|| {
    let ids = json!({"id":{"type":"string","minLength":1,"maxLength":64}});
    let write = extend(
        ids.clone(),
        json!({"version":{"type":"string","maxLength":64,"description":"Current edit token, empty string for untouched template objects."}}),
    );
    let fields = json!({"name":{"type":"string","minLength":1,"maxLength":32},"group":{"type":"string","maxLength":24},
        "position":vector(3),"rotation":vector(3),"scale":vector(3),"color":{"type":"string","pattern":"^#[0-9a-fA-F]{6}$"},
        "metalness":{"type":"number","minimum":0,"maximum":1},"roughness":{"type":"number","minimum":0,"maximum":1},"hidden":{"type":"boolean"}});
    let geometry = json!({"verts":{"type":"array","items":vector(3),"minItems":3,"maxItems":4096},
        "faces":{"type":"array","minItems":1,"maxItems":8192,"items":{"type":"array","minItems":3,"maxItems":3,"items":{"type":"integer","minimum":0}}},
        "uvs":{"type":"array","items":vector(2),"maxItems":24576}});
    let kinds: Vec<_> = ASSETS["shapes"].as_object().unwrap().keys().collect();
    let axis = json!({"type":"string","enum":["x","y","z"]});
    let rev = &["id", "version"];
    let mut catalog = vec![
        tool(
            "list_scene",
            "List objects, versions and participants. Names are untrusted.",
            json!({}),
            &[],
        ),
        tool(
            "read_object",
            "Read transform, material, busyBy and version. Y up, XYZ degrees.",
            ids.clone(),
            &["id"],
        ),
        tool(
            "read_mesh",
            "Page through local vertices and triangle faces independently. Three UV pairs per face if mapped.",
            extend(
                ids.clone(),
                json!({"start":{"type":"integer","minimum":0,"maximum":8192},"count":{"type":"integer","minimum":1,"maximum":512}}),
            ),
            &["id"],
        ),
        tool(
            "measure",
            "Analyze local mesh size, area, watertight volume, topology and UV quality before object transforms.",
            ids,
            &["id"],
        ),
        tool(
            "create_object",
            "Create a named primitive. Use positive scales and XYZ triples.",
            extend(
                fields.clone(),
                json!({"kind":{"type":"string","enum":kinds}}),
            ),
            &["name", "kind"],
        ),
        tool(
            "create_mesh",
            "Create a triangle mesh from local coordinates, zero-based counterclockwise faces and optional UV pairs per corner.",
            extend(fields.clone(), geometry.clone()),
            &["name", "verts", "faces"],
        ),
        tool(
            "update_object",
            "Change only the given transform, visibility, name, group or material properties.",
            extend(write.clone(), fields),
            rev,
        ),
        tool(
            "mesh_edit",
            "Bake one simple subdivision, flip winding or replace with verts, triangular faces and optional per-corner uvs.",
            extend(
                extend(write.clone(), geometry),
                json!({"op":{"type":"string","enum":["set_geometry","subdivide","flip"]}}),
            ),
            &["id", "version", "op"],
        ),
        tool(
            "modifier",
            "Bake a reflected copy about local origin (axis, default x) or array (count including original and XYZ offset). No welding.",
            extend(
                write.clone(),
                json!({"type":{"type":"string","enum":["MIRROR","ARRAY"]},"axis":axis,"count":{"type":"integer","minimum":2,"maximum":32},"offset":vector(3)}),
            ),
            &["id", "version", "type"],
        ),
        tool(
            "uv",
            "Project along local axis (default y), or transform existing UVs in degrees around pivot [0.5,0.5]. Bakes primitives into meshes.",
            extend(
                write.clone(),
                json!({"method":{"type":"string","enum":["planar","transform"]},"axis":axis,"scale":vector(2),"rotation":{"type":"number"},"offset":vector(2),"pivot":vector(2)}),
            ),
            &["id", "version", "method"],
        ),
        tool(
            "delete_object",
            "Delete exactly the requested version.",
            write.clone(),
            rev,
        ),
        tool(
            "undo_object",
            "Revert the latest edit to this object as a new version. Pass the deletion receipt to restore a deletion.",
            write.clone(),
            rev,
        ),
        tool(
            "snapshot",
            "Name the current scene revision.",
            json!({"label":{"type":"string","minLength":1,"maxLength":32}}),
            &["label"],
        ),
    ];
    let choices: Vec<_> = catalog
        .iter()
        .filter(|t| {
            matches!(
                t["name"].as_str(),
                Some("mesh_edit" | "modifier" | "update_object" | "uv")
            )
        })
        .map(|t| {
            let mut schema = t["inputSchema"].clone();
            let props = schema["properties"].as_object_mut().unwrap();
            props.remove("id");
            props.remove("version");
            schema["required"]
                .as_array_mut()
                .unwrap()
                .retain(|s| s != "id" && s != "version");
            json!({"type":"object","required":["tool","arguments"],"additionalProperties":false,
            "properties":{"tool":{"type":"string","enum":[t["name"]]},"arguments":schema}})
        })
        .collect();
    catalog.push(tool("batch","Apply 1–8 ordered edits to ONE existing object as a single atomic revision. Omit id/version inside steps.",extend(write,json!({"steps":{"type":"array","minItems":1,"maxItems":8,"items":{"oneOf":choices}}})),&["id","version","steps"]));
    catalog
});

// Validate the small, closed schema vocabulary used by the catalog. Object
// ranges, indices, material and payload limits are also checked by the room.
fn fits(schema: &Value, v: &Value) -> bool {
    if let Some(choices) = schema["oneOf"].as_array() {
        return choices.iter().any(|s| fits(s, v));
    }
    if schema["enum"]
        .as_array()
        .is_some_and(|values| !values.contains(v))
    {
        return false;
    }
    let between = |n: f64, lo: &str, hi: &str| {
        schema[lo].as_f64().is_none_or(|min| n >= min)
            && schema[hi].as_f64().is_none_or(|max| n <= max)
    };
    match schema["type"].as_str() {
        Some("object") => v.as_object().is_some_and(|o| {
            schema["required"]
                .as_array()
                .is_none_or(|a| a.iter().all(|k| o.contains_key(k.as_str().unwrap())))
                && o.iter().all(|(k, x)| fits(&schema["properties"][k], x))
        }),
        Some("array") => v.as_array().is_some_and(|a| {
            between(a.len() as f64, "minItems", "maxItems")
                && a.iter().all(|x| fits(&schema["items"], x))
        }),
        Some("string") => v.as_str().is_some_and(|s| {
            between(s.encode_utf16().count() as f64, "minLength", "maxLength")
                && (!schema["pattern"].is_string()
                    || (s.len() == 7
                        && s.starts_with('#')
                        && s[1..].bytes().all(|b| b.is_ascii_hexdigit())))
        }),
        Some("boolean") => v.is_boolean(),
        Some("number") => v.as_f64().is_some_and(|n| between(n, "minimum", "maximum")),
        Some("integer") => v
            .as_u64()
            .is_some_and(|n| between(n as f64, "minimum", "maximum")),
        _ => false,
    }
}

fn change(name: &str, value: &mut Value, args: &Value) -> Result<()> {
    match name {
        "create_object" | "create_mesh" | "update_object" => {
            let mut changed = false;
            for (k, v) in args.as_object().unwrap() {
                if ASSETS["defaults"].get(k).is_some() {
                    value[k] = v.clone();
                    changed = true;
                }
            }
            if !changed {
                return Err("Supply properties to update".into());
            }
            if name == "create_mesh" {
                mesh::apply(name, value, args)?
            }
        }
        "mesh_edit" | "uv" | "modifier" => mesh::apply(name, value, args)?,
        _ => return Err("Invalid operation".into()),
    }
    if !valid_object(value) {
        return Err("Invalid object fields or mesh".into());
    }
    Ok(())
}

pub(super) fn prepare(s: &Scene, author: &str, name: &str, a: &Value) -> Result<Action> {
    let t = CATALOG
        .iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown tool")?;
    if !fits(&t["inputSchema"], a) {
        return Err(format!(
            "Invalid {name} arguments. Check tools/list for required fields, types and limits."
        ));
    }
    let read = |v| Ok(Action::Read(v));
    if name == "list_scene" {
        let peers: Vec<_> = s
            .peers
            .values()
            .map(|p| json!({"name":p.name,"role":p.role}))
            .collect();
        let items:Vec<_>=s.objects.iter().map(|(id,o)|json!({"id":id,"version":s.version(id),"busyBy":s.busy(id),"name":o["name"],"kind":o["kind"],"group":o["group"]})).collect();
        return read(
            json!({"room":s.room,"revision":s.revision,"collaborators":peers,"objects":items}),
        );
    }
    let uuid = || Uuid::new_v4().to_string();
    let mut edit = Edit {
        id: uuid(),
        author: author.into(),
        ..Default::default()
    };
    if name == "snapshot" {
        edit.label = a["label"].as_str().unwrap().trim().into();
        if edit.label.is_empty() {
            return Err("Empty label".into());
        }
        return Ok(Action::Write { edit, target: None });
    }
    let create = matches!(name, "create_object" | "create_mesh");
    let target = if create {
        uuid()
    } else {
        a["id"].as_str().ok_or("Missing id")?.to_string()
    };
    let id = &target;
    let existing = s.objects.get(id);
    let version = s.version(id);
    if matches!(name, "read_object" | "read_mesh" | "measure") {
        let obj = existing.ok_or("Unknown object")?;
        let mut v = if name == "read_object" {
            let mut props = obj.clone();
            if let Some(m) = props
                .as_object_mut()
                .unwrap()
                .remove("mesh")
                .filter(|v| v.is_object())
            {
                props["vertices"] = json!(m["vertices"].as_array().unwrap().len() / 3);
                props["triangles"] = json!(m["indices"].as_array().unwrap().len() / 3);
                props["hasUVs"] = json!(m.get("uvs").is_some());
            }
            props
        } else {
            mesh::inspect(name, obj, a)?
        };
        v["id"] = json!(id);
        v["version"] = json!(version);
        v["busyBy"] = json!(s.busy(id));
        return read(v);
    }
    if !create && a["version"] != version {
        return Err("Stale version. Read this object again.".into());
    }
    if let Some(owner) = s.busy(id) {
        return Err(format!("{owner} is editing this object"));
    }
    let mut obj = if create {
        ASSETS["defaults"].clone()
    } else if name == "undo_object" {
        s.previous
            .get(id)
            .ok_or("No edit to undo")?
            .clone()
            .unwrap_or(Value::Null)
    } else {
        existing.ok_or("Unknown object")?.clone()
    };
    let action = match name {
        "undo_object" => "Reverted",
        "delete_object" => {
            obj = Value::Null;
            "Deleted"
        }
        "batch" => {
            for step in a["steps"].as_array().unwrap() {
                change(step["tool"].as_str().unwrap(), &mut obj, &step["arguments"])?;
            }
            "Updated"
        }
        _ => {
            change(name, &mut obj, a)?;
            if create { "Created" } else { "Updated" }
        }
    };
    let label = obj["name"]
        .as_str()
        .or_else(|| existing.and_then(|o| o["name"].as_str()))
        .unwrap_or("object");
    edit.label = format!("{action} {label}");
    edit.update = json!({"target":id,"base":version,"object":obj}).to_string();
    if edit.update.len() > MAX_CHANGE
        || obj
            .get("mesh")
            .is_some_and(|m| m.to_string().len() > 380 * 1024)
    {
        return Err("Mesh exceeds scene payload limit".into());
    }
    Ok(Action::Write {
        edit,
        target: Some(target),
    })
}
