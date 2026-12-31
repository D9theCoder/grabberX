//! Lossless.dll to shaders the phone can run, on the phone itself. Nothing of the file is shown, logged or kept but the
//! translated shaders, in the app's own folder.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write as _;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use sha2::{Digest, Sha256};

use crate::plan::{Version, shaders};
use crate::{bundle, pe, spirv};

type Result<T> = std::result::Result<T, String>;
type Translate<'a> = &'a (dyn Fn(&[u8]) -> Result<Vec<u32>> + Sync);

/// Raise it when the same file would give other shaders.
const RECIPE: &[u8] = b"grabberX 1\n";
const OTHER_FILE: &str = "This isn't Lossless.dll from Lossless Scaling, or it is damaged.";
const OTHER_VERSION: &str = "This version of Lossless Scaling isn't supported. Update Lossless Scaling, or grabberX.";

/// Every shader some mode of `version` runs, with what it binds.
fn wanted(version: Version) -> BTreeMap<u32, [usize; 4]> {
    [false, true].into_iter().flat_map(|performance| shaders(version, performance)).collect()
}

/// Translates one shader and makes sure that it is what the plan takes it for.
fn shader(id: u32, dxbc: &[u8], [buffers, samplers, inputs, outputs]: [usize; 4], translate: Translate) -> Result<Vec<u32>> {
    let mut words = translate(dxbc)?;
    spirv::write_out_group_size(&mut words)?;
    spirv::only_flushes(&words)?;
    let declared =
        |binding: u32| [(0, buffers), (16, samplers), (32, inputs), (48, outputs)].iter().any(|&(first, count)| (first..first + count as u32).contains(&binding));
    if !spirv::bindings(&words)?.into_iter().all(declared) {
        return Err(format!("shader {id} isn't the one it was"));
    }
    Ok(words)
}

/// The bundles of the versions of LSFG whose shaders are in the library `file`. Says why when there are none.
pub fn translated(file: &[u8], translate: Translate) -> Result<Vec<(Version, Vec<u8>)>> {
    let data = pe::raw_data(file).ok_or(OTHER_FILE)?;
    let mut made = Vec::new();
    let mut failure = OTHER_VERSION.to_string();
    for version in [Version::Lsfg31, Version::Lsfg4] {
        let work: Option<Vec<_>> = wanted(version).into_iter().map(|(id, counts)| Some((id, counts, *data.get(&id).filter(|code| code.starts_with(b"DXBC"))?))).collect();
        let Some(work) = work else { continue };
        let (next, done) = (AtomicUsize::new(0), Mutex::new(Vec::new()));
        let threads = std::thread::available_parallelism().map_or(1, |count| count.get() / 2).clamp(1, 4);
        std::thread::scope(|scope| {
            for _ in 0..threads {
                scope.spawn(|| {
                    while let Some(&(id, counts, code)) = work.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let words = shader(id, code, counts, translate).map(|words| (id, words));
                        done.lock().unwrap_or_else(|broken| broken.into_inner()).push(words);
                    }
                });
            }
        });
        let done: Result<BTreeMap<_, _>> = done.into_inner().unwrap_or_else(|broken| broken.into_inner()).into_iter().collect();
        match done {
            Ok(done) => made.push((version, bundle::write(&done))),
            Err(error) => failure = format!("{OTHER_VERSION} ({error})"),
        }
    }
    if made.is_empty() { Err(failure) } else { Ok(made) }
}

/// Named as the PC names its bundles (`bundleName` in `packages/shared/src/lib/lsfg.ts`), by the library they are from.
fn name(version: Version, file: &[u8]) -> String {
    let hash = Sha256::new().chain_update(RECIPE).chain_update(file).finalize();
    let id: String = hash.iter().take(8).map(|byte| format!("{byte:02x}")).collect();
    if version == Version::Lsfg31 { format!("{id}.bin") } else { format!("{}-{id}.bin", version.name()) }
}

#[cfg(unix)]
fn only_ours(path: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn only_ours(_: &Path, _: u32) -> std::io::Result<()> {
    Ok(())
}

/// Puts `bytes` at `path` whole or not at all.
fn put(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let part = path.with_extension("part");
    let mut file = fs::File::create(&part)?;
    only_ours(&part, 0o600)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&part, path)
}

/// Translates the library at `source` into `folder`, in place of what was there. Returns the names of the files made.
pub fn import(source: &Path, folder: &Path, translate: Translate) -> Result<Vec<String>> {
    let file = fs::read(source).map_err(|error| format!("The file couldn't be read: {error}"))?;
    let made = translated(&file, translate)?;
    let store = || -> std::io::Result<Vec<String>> {
        fs::create_dir_all(folder)?;
        only_ours(folder, 0o700)?;
        let mut names = Vec::new();
        for (version, bytes) in &made {
            let name = name(*version, &file);
            put(&folder.join(&name), bytes)?;
            names.push(name);
        }
        // Only once the new ones are whole.
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let other = entry.file_name().to_str().is_none_or(|name| !names.iter().any(|made| made == name));
            if other && entry.path() != source && entry.file_type()?.is_file() {
                fs::remove_file(entry.path())?;
            }
        }
        Ok(names)
    };
    store().map_err(|error| format!("The shaders couldn't be saved: {error}"))
}

/// Whether the file at `path` is a whole bundle.
pub fn is_whole(path: &Path) -> bool {
    fs::read(path).is_ok_and(|file| bundle::read(&file).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pe::maker;
    use crate::spirv::asm;

    /// A library with a made-up shader for each of `versions`: `DXBC`, and then the bindings the shader is to have.
    fn library(versions: &[Version], spoil: Option<(u32, &[u8])>) -> Vec<u8> {
        let mut all: BTreeMap<u32, Vec<u8>> = BTreeMap::new();
        for (id, [buffers, samplers, inputs, outputs]) in versions.iter().flat_map(|&version| wanted(version)) {
            let kinds = [(0u8, buffers), (16, samplers), (32, inputs), (48, outputs)];
            let bindings = kinds.into_iter().flat_map(|(first, count)| first..first + count as u8);
            all.insert(id, b"DXBC".iter().copied().chain(bindings).collect());
        }
        if let Some((id, bytes)) = spoil {
            all.insert(id, bytes.to_vec());
        }
        maker::library(true, &all.iter().map(|(&id, bytes)| (10, id, &bytes[..])).collect::<Vec<_>>())
    }

    fn translate(dxbc: &[u8]) -> Result<Vec<u32>> {
        let bindings: Vec<u32> = dxbc[4..].iter().map(|&binding| binding.into()).collect();
        Ok(asm::shader(&bindings))
    }

    fn versions(file: &[u8], translate: Translate) -> Vec<Version> {
        translated(file, translate).map(|made| made.into_iter().map(|(version, _)| version).collect()).unwrap_or_default()
    }

    #[test]
    fn each_version_in_the_library_is_made_and_no_other() {
        for wanted in [vec![Version::Lsfg31], vec![Version::Lsfg4], vec![Version::Lsfg31, Version::Lsfg4]] {
            let made = translated(&library(&wanted, None), &translate).unwrap();
            assert_eq!(made.iter().map(|&(version, _)| version).collect::<Vec<_>>(), wanted);
            for (version, bytes) in made {
                let mut ids: Vec<u32> = bundle::read(&bytes).unwrap().into_keys().collect();
                ids.sort_unstable();
                assert_eq!(ids, crate::plan::shader_ids(version));
            }
        }
    }

    #[test]
    fn a_version_with_one_wrong_shader_is_left_out() {
        let both = [Version::Lsfg31, Version::Lsfg4];
        // Gone, no shader at all, and one that binds what the plan knows nothing of.
        for wrong in [&b""[..], b"DXIL", b"DXBC\x3f"] {
            assert_eq!(versions(&library(&both, Some((410, wrong))), &translate), [Version::Lsfg31]);
            assert_eq!(versions(&library(&both, Some((260, wrong))), &translate), [Version::Lsfg4]);
        }
        let refuses = |dxbc: &[u8]| if dxbc == b"DXBC" { Err("no".to_string()) } else { translate(dxbc) };
        assert_eq!(versions(&library(&both, Some((410, b"DXBC"))), &refuses), [Version::Lsfg31]);
        let keeps = |_: &[u8]| Ok(asm::keeping_denormals());
        assert!(translated(&library(&both, None), &keeps).is_err());
    }

    #[test]
    fn another_file_is_named_as_such() {
        assert_eq!(translated(b"not a library", &translate), Err(OTHER_FILE.into()));
        assert_eq!(translated(&library(&[], Some((1, b"DXBC"))), &translate), Err(OTHER_VERSION.into()));
    }

    #[test]
    fn a_new_library_replaces_the_old_and_a_bad_one_changes_nothing() {
        let folder = std::env::temp_dir().join(format!("grabberx-lsfg-import-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let source = folder.join("source");
        let kept = folder.join("kept");
        let listed = || {
            let mut names: Vec<String> = fs::read_dir(&kept).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
            names.sort();
            names
        };
        let bring = |file: &[u8]| {
            fs::write(&source, file).unwrap();
            import(&source, &kept, &translate).map(|mut names| {
                names.sort();
                names
            })
        };
        let first = bring(&library(&[Version::Lsfg31, Version::Lsfg4], None)).unwrap();
        assert!(first.len() == 2 && listed() == first && first.iter().all(|name| is_whole(&kept.join(name))));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!((mode(&kept), mode(&kept.join(&first[0]))), (0o700, 0o600));
        }
        assert!(bring(b"something else").is_err());
        assert_eq!(listed(), first);
        let second = bring(&library(&[Version::Lsfg31], None)).unwrap();
        assert!(second.len() == 1 && listed() == second && !first.contains(&second[0]));
        fs::write(kept.join(&second[0]), b"LSFG").unwrap();
        assert!(!is_whole(&kept.join(&second[0])));
        fs::remove_dir_all(&folder).unwrap();
    }
}
