//! The shaders inside the user's own copy of Lossless Scaling, read when the program starts. Nothing of that file is
//! copied anywhere or shipped with grabberX.

use std::path::Path;

use crate::pe;

/// The compiled shaders named by `ids`, in that order.
pub fn shaders(path: &Path, ids: &[u32]) -> Result<Vec<Vec<u8>>, String> {
    let data = std::fs::read(path).map_err(|error| format!("cannot read {}: {error}", path.display()))?;
    let found = pe::raw_data(&data).ok_or_else(|| format!("{} is not a Lossless.dll", path.display()))?;
    ids.iter()
        .map(|id| match found.get(id) {
            Some(code) if code.starts_with(b"DXBC") => Ok(code.to_vec()),
            _ => Err(format!("this version of Lossless Scaling is not supported (shader {id} is missing). Update Lossless Scaling, or grabberX.")),
        })
        .collect()
}
