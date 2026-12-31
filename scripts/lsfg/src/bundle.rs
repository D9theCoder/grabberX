//! The file the translated shaders of one version of LSFG are kept in: `LSFG`, a format number, how many shaders, and for
//! each its resource id, its length in bytes and its SPIR-V, all numbers as 32 bits, lowest byte first.
//!
//! Format 1 is what the PC makes (`apps/desktop/src/server/smooth/lsfg.ts`), whose way to the phone is checked by HTTPS.
//! Format 2, which the phone makes itself, ends in the SHA-256 of everything before it.

use std::collections::{BTreeMap, HashMap};

use sha2::{Digest, Sha256};

use crate::spirv;

type Result<T> = std::result::Result<T, String>;

const MAGIC: &[u8] = b"LSFG";
const FROM_PC: u32 = 1;
const OWN: u32 = 2;
const HASH: usize = 32;

fn damaged() -> String {
    "the shaders are damaged".into()
}

/// Takes `size` bytes off the front of `data`.
fn take<'a>(data: &mut &'a [u8], size: usize) -> Result<&'a [u8]> {
    let (front, rest) = data.split_at_checked(size).ok_or_else(damaged)?;
    *data = rest;
    Ok(front)
}

fn word(data: &mut &[u8]) -> Result<u32> {
    Ok(u32::from_le_bytes(take(data, 4)?.try_into().map_err(|_| damaged())?))
}

/// The shaders by their resource ids, ready for the driver.
pub fn read(file: &[u8]) -> Result<HashMap<u32, Vec<u32>>> {
    let mut rest = file;
    if take(&mut rest, 4)? != MAGIC {
        return Err(damaged());
    }
    match word(&mut rest)? {
        FROM_PC => {}
        OWN => {
            let (body, hash) = file.split_at_checked(file.len().saturating_sub(HASH)).ok_or_else(damaged)?;
            if body.len() < 12 || Sha256::digest(body).as_slice() != hash {
                return Err(damaged());
            }
            rest = &body[8..];
        }
        _ => return Err("the shaders are for another version of grabberX".into()),
    }
    let mut shaders = HashMap::new();
    for _ in 0..word(&mut rest)? {
        let (id, length) = (word(&mut rest)?, word(&mut rest)? as usize);
        let (words, over) = take(&mut rest, length)?.as_chunks::<4>();
        let mut words: Vec<u32> = words.iter().map(|&word| u32::from_le_bytes(word)).collect();
        if !over.is_empty() {
            return Err(damaged());
        }
        spirv::write_out_group_size(&mut words)?;
        shaders.insert(id, words);
    }
    Ok(shaders)
}

/// The file for `shaders`, in the phone's own format.
pub fn write(shaders: &BTreeMap<u32, Vec<u32>>) -> Vec<u8> {
    let mut words = vec![OWN, shaders.len() as u32];
    for (&id, code) in shaders {
        words.extend([id, 4 * code.len() as u32]);
        words.extend(code);
    }
    let mut file = MAGIC.to_vec();
    file.extend(words.into_iter().flat_map(u32::to_le_bytes));
    let hash = Sha256::digest(&file);
    file.extend(hash);
    file
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spirv::asm;

    fn shaders() -> BTreeMap<u32, Vec<u32>> {
        [(255, &[0, 32][..]), (256, &[16]), (401, &[])]
            .into_iter()
            .map(|(id, bindings)| {
                let mut code = asm::shader(bindings);
                spirv::write_out_group_size(&mut code).unwrap();
                (id, code)
            })
            .collect()
    }

    /// The same shaders as the PC sends them.
    fn from_pc() -> Vec<u8> {
        let mut file = write(&shaders());
        file.truncate(file.len() - HASH);
        file[4..8].copy_from_slice(&FROM_PC.to_le_bytes());
        file
    }

    #[test]
    fn what_is_written_is_read_back_and_the_pcs_files_still_are() {
        let expected: HashMap<_, _> = shaders().into_iter().collect();
        assert_eq!(read(&write(&shaders())), Ok(expected.clone()));
        assert_eq!(read(&from_pc()), Ok(expected));
    }

    #[test]
    fn a_file_of_our_own_with_any_byte_changed_or_missing_is_refused() {
        let file = write(&shaders());
        for at in 0..file.len() {
            let mut changed = file.clone();
            changed[at] ^= 1;
            // Turned into the PC's format it has no hash to check, and is read as what it says.
            if at != 4 {
                assert!(read(&changed).is_err(), "byte {at}");
            }
            assert!(read(&file[..at]).is_err(), "cut to {at}");
        }
    }

    #[test]
    fn a_damaged_file_from_the_pc_never_ends_the_app() {
        let file = from_pc();
        for at in 0..file.len() {
            assert!(read(&file[..at]).is_err());
            for value in [0, 1, 0x80, 0xff] {
                let mut changed = file.clone();
                changed[at] = value;
                let _ = read(&changed);
            }
        }
        assert!(read(b"LSFG\x03\0\0\0\0\0\0\0").is_err());
    }
}
