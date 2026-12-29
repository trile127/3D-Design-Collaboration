use super::*;
use crate::wire::Record;

fn commit(scene: &mut Scene, name: &str, args: Value) -> String {
    let Action::Write { edit, .. } = tools::prepare(scene, "Atlas", name, &args).unwrap() else {
        panic!("expected edit")
    };
    let version = edit.id.clone();
    scene
        .apply(&Out::Record(Record {
            seq: scene.revision + 1,
            edit: Some(edit),
            time: 0,
        }))
        .unwrap();
    version
}

#[test]
fn starter_assets_and_topology() {
    let s = Scene::new("beacon-point");
    assert_eq!(s.objects.len(), 88);
    for obj in s.objects.values() {
        assert!(crate::scene::valid_object(obj))
    }
    assert_eq!(s.version("door"), "");
    let Action::Read(report) =
        tools::prepare(&s, "Atlas", "measure", &json!({"id":"door"})).unwrap()
    else {
        panic!()
    };
    assert_eq!(report["vertices"], 8);
    assert_eq!(report["watertight"], true);
    assert_eq!(report["area"], 6.0);
    assert!(Scene::new("new").objects.is_empty());
}

#[test]
fn versioned_mesh_batch_and_undo() {
    let mut s = Scene::new("beacon-point");
    let before = s.objects["door"].clone();
    let args = json!({"id":"door","version":"","steps":[
        {"tool":"uv","arguments":{"method":"planar","axis":"z"}},
        {"tool":"mesh_edit","arguments":{"op":"subdivide"}}
    ]});
    let version = commit(&mut s, "batch", args.clone());
    let mesh = &s.objects["door"]["mesh"];
    assert_eq!(mesh["uvs"].as_array().unwrap().len(), 48 * 6);
    assert_eq!(mesh["vertices"].as_array().unwrap().len(), 26 * 3);
    assert!(tools::prepare(&s, "Atlas", "batch", &args).is_err());
    commit(
        &mut s,
        "undo_object",
        json!({"id":"door","version":version}),
    );
    assert_eq!(s.objects["door"], before);
    assert_eq!(s.revision, 2);
}

#[test]
fn reject_invalid_data_and_unsupported_calls() {
    let s = Scene::new("beacon-point");
    for (name, args) in [
        ("exec", json!({})),
        (
            "create_mesh",
            json!({"name":"test","verts":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,3]]}),
        ),
        (
            "create_mesh",
            json!({"name":"test","verts":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]],"uvs":[[0,0]]}),
        ),
        (
            "mesh_edit",
            json!({"id":"door","version":"","op":"flip","faces":[[0,1,2]]}),
        ),
        (
            "modifier",
            json!({"id":"door","version":"","type":"ARRAY","count":1000000}),
        ),
        (
            "update_object",
            json!({"id":"door","version":"","scale":[0,1,1]}),
        ),
        ("update_object", json!({"id":"door","color":"#123456"})),
        (
            "batch",
            json!({"id":"door","version":"","steps":[{"tool":"update_object","arguments":{"name":"Pending"}},{"tool":"uv","arguments":{"method":"transform","rotation":10}}]}),
        ),
    ] {
        assert!(tools::prepare(&s, "Atlas", name, &args).is_err(), "{name}")
    }
    assert_eq!(s.objects["door"]["name"], "Door");
}

#[tokio::test]
async fn discovery_needs_no_running_room() {
    let mut agent = Agent::local("http://localhost:8787", "test", "Ada").unwrap();
    let list = agent
        .dispatch(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}))
        .await
        .unwrap();
    assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 14);
    let error = agent
        .dispatch(
            json!({"jsonrpc":"2.0","id":"abc","method":"tools/call","params":{"name":"exec"}}),
        )
        .await
        .unwrap();
    assert_eq!(error["error"]["code"], -32602);
    assert!(
        agent
            .dispatch(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await
            .is_none()
    );
}
