//! The shaders inside the user's own copy of Lossless Scaling, read when the program starts. Nothing of that file is
//! copied anywhere or shipped with grabberX.

use std::collections::HashMap;
use std::path::Path;

/// PE resource type of raw data.
const RT_RCDATA: u32 = 10;

fn u16_at(data: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?) as usize)
}

fn u32_at(data: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?) as usize)
}

/// The `(name or id, offset)` pairs of one folder of the resource tree.
fn entries(data: &[u8], at: usize) -> Option<Vec<(u32, usize)>> {
    let count = u16_at(data, at + 12)? + u16_at(data, at + 14)?;
    (0..count).map(|i| Some((u32_at(data, at + 16 + 8 * i)? as u32, u32_at(data, at + 20 + 8 * i)?))).collect()
}

fn resources(data: &[u8]) -> Option<HashMap<u32, &[u8]>> {
    let pe = u32_at(data, 0x3c)?;
    if data.get(pe..pe + 4)? != b"PE\0\0" {
        return None;
    }
    let (sections, optional_size) = (u16_at(data, pe + 6)?, u16_at(data, pe + 20)?);
    let optional = pe + 24;
    let directories = optional + if u16_at(data, optional)? == 0x20b { 112 } else { 96 };
    let resource_rva = u32_at(data, directories + 16)?;
    let table: Vec<(usize, usize, usize)> = (0..sections)
        .map(|i| {
            let base = optional + optional_size + 40 * i;
            let (virtual_size, virtual_address) = (u32_at(data, base + 8)?, u32_at(data, base + 12)?);
            let (raw_size, raw) = (u32_at(data, base + 16)?, u32_at(data, base + 20)?);
            Some((virtual_address, virtual_size.max(raw_size), raw))
        })
        .collect::<Option<_>>()?;
    let offset = |rva: usize| table.iter().find(|(start, size, _)| rva >= *start && rva < start + size).map(|(start, _, raw)| raw + rva - start);
    let root = offset(resource_rva)?;
    let folder = |target: usize| root + (target & 0x7fff_ffff);
    let mut found = HashMap::new();
    for (kind, target) in entries(data, root)? {
        if kind != RT_RCDATA {
            continue;
        }
        for (id, names) in entries(data, folder(target))? {
            // One language each; the first is the one there is.
            let Some(&(_, leaf)) = entries(data, folder(names))?.first() else { continue };
            let (rva, size) = (u32_at(data, root + leaf)?, u32_at(data, root + leaf + 4)?);
            let start = offset(rva)?;
            found.insert(id, data.get(start..start + size)?);
        }
    }
    Some(found)
}

/// The compiled shaders named by `ids`, in that order.
pub fn shaders(path: &Path, ids: &[u32]) -> Result<Vec<Vec<u8>>, String> {
    let data = std::fs::read(path).map_err(|error| format!("cannot read {}: {error}", path.display()))?;
    let found = resources(&data).ok_or_else(|| format!("{} is not a Lossless.dll", path.display()))?;
    ids.iter()
        .map(|id| match found.get(id) {
            Some(code) if code.starts_with(b"DXBC") => Ok(code.to_vec()),
            _ => Err(format!("this version of Lossless Scaling is not supported (shader {id} is missing). Update Lossless Scaling, or grabberX.")),
        })
        .collect()
}
