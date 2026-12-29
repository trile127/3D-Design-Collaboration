//! Only bounded triangle buffers cross the room. Modifiers are baked so every
//! participant sees the same geometry even without an open Blender process.
use super::{ASSETS, Result};
use crate::scene::Mesh;
use serde_json::{Value, json};
use std::collections::HashMap;
use studio_bmcp::{
    self as geom, MeshData,
    args::{MeshEditArgs, MeshEditOp, MeshSetArgs, ModifierArgs, UvArgs, UvMethod},
};

const LIMIT: &str =
    "Mesh needs 3–4096 vertices, 1–8192 valid triangles and optional UVs for every corner";
fn decode<T: serde::de::DeserializeOwned>(args: &Value) -> Result<T> {
    serde_json::from_value(args.clone()).map_err(|e| format!("Invalid tool arguments: {e}"))
}
fn source(o: &Value) -> Result<Mesh> {
    let mesh: Mesh = decode(if o["kind"] == "mesh" {
        &o["mesh"]
    } else {
        &ASSETS["shapes"][o["kind"].as_str().ok_or("Missing kind")?]
    })?;
    if !mesh.valid() {
        return Err(LIMIT.into());
    }
    Ok(mesh)
}

fn from_args(a: MeshSetArgs) -> Result<Mesh> {
    let mut indices = vec![];
    for f in a.faces {
        if f.len() != 3 || f[0] == f[1] || f[1] == f[2] || f[0] == f[2] {
            return Err("Use triangles with three different vertex indices".into());
        }
        indices.extend(f);
    }
    let m = Mesh {
        vertices: a.verts.into_iter().flatten().map(f64::from).collect(),
        indices,
        uvs: a.uvs.into_iter().flatten().collect(),
    };
    if !m.valid() {
        return Err(LIMIT.into());
    }
    Ok(m)
}

fn data(mesh: &Mesh) -> MeshData {
    let mut data = MeshData {
        co: mesh.vertices.iter().map(|v| *v as f32).collect(),
        uv: (!mesh.uvs.is_empty()).then(|| mesh.uvs.clone()),
        ..Default::default()
    };
    let mut edges = HashMap::new();
    for tri in mesh.indices.chunks_exact(3) {
        data.loop_start.push(data.loop_verts.len() as i32);
        for i in 0..3 {
            let (a, b) = (tri[i] as i32, tri[(i + 1) % 3] as i32);
            let edge = *edges.entry((a.min(b), a.max(b))).or_insert_with(|| {
                let n = data.edge_count() as i32;
                data.edges.extend([a, b]);
                n
            });
            data.loop_verts.push(a);
            data.loop_edges.push(edge);
        }
    }
    data
}

pub(super) fn inspect(name: &str, o: &Value, args: &Value) -> Result<Value> {
    let m = source(o)?;
    if name == "measure" {
        let a = geom::analyze(&data(&m));
        return Ok(
            json!({"space":"local","vertices":a.verts,"triangles":a.tris,"edges":a.edges,
            "size":a.size,"area":a.area,"watertight":a.watertight(),"shells":a.shells,
            "signedVolume":a.watertight().then_some(a.volume),"boundaryEdges":a.boundary_edges,
            "nonmanifoldEdges":a.nonmanifold_edges,"flippedEdges":a.flipped_edges,
            "degenerateFaces":a.degenerate_faces,"looseVertices":a.loose_verts,"duplicateVertices":a.duplicate_verts,
            "uv":a.uv.map(|u|json!({"outside":u.outside,"collapsedFaces":u.collapsed_faces}))}),
        );
    }
    let start = args["start"].as_u64().unwrap_or(0) as usize;
    let count = args["count"].as_u64().unwrap_or(128) as usize;
    Ok(
        json!({"vertexCount":m.vertices.len()/3,"faceCount":m.indices.len()/3,"start":start,
        "verts":m.vertices.chunks_exact(3).skip(start).take(count).collect::<Vec<_>>(),
        "faces":m.indices.chunks_exact(3).skip(start).take(count).collect::<Vec<_>>(),
        "uvs":m.uvs.chunks_exact(6).skip(start).take(count).flat_map(|f|f.chunks_exact(2)).collect::<Vec<_>>() }),
    )
}

fn flip(m: &mut Mesh) {
    for tri in m.indices.chunks_exact_mut(3) {
        tri.swap(1, 2)
    }
    for f in m.uvs.chunks_exact_mut(6) {
        f.swap(2, 4);
        f.swap(3, 5)
    }
}

// Midpoints are shared across neighboring faces. UVs stay per corner.
fn subdivide(m: &mut Mesh) -> Result<()> {
    if m.indices.len() > 8192 * 3 / 4 {
        return Err(LIMIT.into());
    }
    let mut shared = HashMap::new();
    let indices = std::mem::take(&mut m.indices);
    let uvs = std::mem::take(&mut m.uvs);
    for (i, f) in indices.chunks_exact(3).enumerate() {
        let mut v = [f[0], f[1], f[2], 0, 0, 0];
        let mut uv = [[0f32; 2]; 6];
        for k in 0..3 {
            let (a, b) = (f[k], f[(k + 1) % 3]);
            v[k + 3] = *shared.entry((a.min(b), a.max(b))).or_insert_with(|| {
                let id = (m.vertices.len() / 3) as u32;
                for axis in 0..3 {
                    m.vertices.push(
                        (m.vertices[a as usize * 3 + axis] + m.vertices[b as usize * 3 + axis])
                            * 0.5,
                    );
                }
                id
            });
            if m.vertices.len() > 4096 * 3 {
                return Err(LIMIT.into());
            }
            if !uvs.is_empty() {
                for d in 0..2 {
                    uv[k][d] = uvs[i * 6 + 2 * k + d];
                    uv[k + 3][d] = (uv[k][d] + uvs[i * 6 + 2 * ((k + 1) % 3) + d]) * 0.5;
                }
            }
        }
        for k in [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5] {
            m.indices.push(v[k]);
            if !uvs.is_empty() {
                m.uvs.extend(uv[k])
            }
        }
    }
    Ok(())
}

fn modifier(m: &mut Mesh, args: &Value) -> Result<()> {
    let settings: ModifierArgs = decode(args)?;
    let mut copy = m.clone();
    let (count, offset) = match settings.kind.as_deref() {
        Some("MIRROR") => {
            let axis = match args["axis"].as_str().unwrap_or("x") {
                "x" => 0,
                "y" => 1,
                "z" => 2,
                _ => return Err("Invalid mirror axis".into()),
            };
            for p in copy.vertices.chunks_exact_mut(3) {
                p[axis] *= -1.0
            }
            flip(&mut copy);
            (2, [0.; 3])
        }
        Some("ARRAY") => (
            args["count"].as_u64().ok_or("Supply count and offset")? as usize,
            decode::<[f64; 3]>(&args["offset"])?,
        ),
        _ => return Err("Use MIRROR or ARRAY".into()),
    };
    if count * m.vertices.len() > 3 * 4096 || count * m.indices.len() > 3 * 8192 {
        return Err(LIMIT.into());
    }
    for n in 1..count {
        let base = (m.vertices.len() / 3) as u32;
        m.vertices.extend(
            copy.vertices
                .iter()
                .enumerate()
                .map(|(k, v)| v + offset[k % 3] * n as f64),
        );
        m.indices.extend(copy.indices.iter().map(|i| base + i));
        m.uvs.extend_from_slice(&copy.uvs);
    }
    Ok(())
}

fn uv(m: &mut Mesh, args: &Value) -> Result<()> {
    let mut params = args.clone();
    params["objects"] = json!([]);
    let u: UvArgs = decode(&params)?;
    match u.method {
        UvMethod::Planar => {
            let normal = match u.axis.as_deref().unwrap_or("y") {
                "x" => [1., 0., 0.],
                "y" => [0., 1., 0.],
                "z" => [0., 0., 1.],
                _ => return Err("Invalid projection axis".into()),
            };
            let (a, b) = geom::planar_basis(normal);
            let co: Vec<[f64; 3]> = m
                .vertices
                .chunks_exact(3)
                .map(|p| [p[0], p[1], p[2]])
                .collect();
            m.uvs = geom::planar_uvs(&co, &data(m).loop_verts, a, b, None)
                .ok_or("Projection collapsed")?;
        }
        UvMethod::Transform => {
            if m.uvs.is_empty() {
                return Err("Create a planar UV map first".into());
            }
            geom::transform_uvs(
                &mut m.uvs,
                u.scale.unwrap_or([1., 1.]),
                u.rotation.unwrap_or(0.).to_radians(),
                u.offset.unwrap_or([0., 0.]),
                u.pivot.unwrap_or([0.5, 0.5]),
            );
        }
        _ => return Err("Unsupported UV method".into()),
    }
    Ok(())
}

pub(super) fn apply(name: &str, o: &mut Value, args: &Value) -> Result<()> {
    // Reject combinations where an unused parameter could make the caller
    // believe a different operation was committed.
    let forbidden: &[&str] = match name {
        "mesh_edit" if args["op"] != "set_geometry" => &["verts", "faces", "uvs"],
        "modifier" if args["type"] == "MIRROR" => &["count", "offset"],
        "modifier" => &["axis"],
        "uv" if args["method"] == "planar" => &["offset", "scale", "pivot", "rotation"],
        "uv" => &["axis"],
        _ => &[],
    };
    if let Some(field) = forbidden.iter().find(|k| args.get(**k).is_some()) {
        return Err(format!("Unexpected field {field} for this operation"));
    }
    let mut m = if name == "create_mesh" {
        let mut params = args.clone();
        params["object"] = args["name"].clone();
        from_args(decode(&params)?)?
    } else {
        source(o)?
    };
    match name {
        "mesh_edit" => {
            let params: MeshEditArgs = decode(args)?;
            match params.op {
                MeshEditOp::SetGeometry => m = from_args(params.to_set_geometry())?,
                MeshEditOp::Subdivide => subdivide(&mut m)?,
                MeshEditOp::Flip => flip(&mut m),
                _ => return Err("Unsupported mesh operation".into()),
            }
        }
        "modifier" => modifier(&mut m, args)?,
        "uv" => uv(&mut m, args)?,
        "create_mesh" => {}
        _ => return Err("Unsupported geometry tool".into()),
    }
    if !m.valid() {
        return Err(LIMIT.into());
    }
    o["kind"] = json!("mesh");
    o["mesh"] = json!(m);
    Ok(())
}
