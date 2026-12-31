//! Reads the raw data (`RT_RCDATA`) in a Windows library. The file is whatever the user chose, so nothing in it is
//! believed: every offset is checked before it is followed.

use std::collections::HashMap;

/// PE resource type of raw data.
const RT_RCDATA: u32 = 10;
/// Marks a name in place of a number, or a folder in place of data.
const HIGH_BIT: u32 = 1 << 31;

fn part(data: &[u8], at: usize, size: usize) -> Option<&[u8]> {
    data.get(at..at.checked_add(size)?)
}

fn u16_at(data: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(part(data, at, 2)?.try_into().ok()?).into())
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(part(data, at, 4)?.try_into().ok()?))
}

struct Section {
    address: u32,
    size: u32,
    raw: usize,
    raw_size: usize,
}

struct Library<'a> {
    file: &'a [u8],
    sections: Vec<Section>,
}

impl<'a> Library<'a> {
    /// The file from `address` in the loaded library to the end of its section.
    fn from(&self, address: u32) -> Option<&'a [u8]> {
        let section = self.sections.iter().find(|section| address.checked_sub(section.address).is_some_and(|into| into < section.size))?;
        part(self.file, section.raw, section.raw_size)?.get((address - section.address) as usize..)
    }
}

/// The `(name or number, target)` pairs of one folder of the resource tree.
fn entries(tree: &[u8], at: usize) -> Option<Vec<(u32, u32)>> {
    let folder = tree.get(at..)?;
    let count = u16_at(folder, 12)? + u16_at(folder, 14)?;
    (0..count).map(|i| Some((u32_at(folder, 16 + 8 * i)?, u32_at(folder, 20 + 8 * i)?))).collect()
}

fn folder(target: u32) -> Option<usize> {
    (target & HIGH_BIT != 0).then_some((target & !HIGH_BIT) as usize)
}

/// Every numbered piece of raw data. In more than one language, the first is taken. None for a file that is no whole
/// Windows library.
pub fn raw_data(file: &[u8]) -> Option<HashMap<u32, &[u8]>> {
    let pe = file.get(u32_at(file, 0x3c)? as usize..)?;
    if !file.starts_with(b"MZ") || !pe.starts_with(b"PE\0\0") {
        return None;
    }
    let (count, optional_size) = (u16_at(pe, 6)?, u16_at(pe, 20)?);
    let optional = part(pe, 24, optional_size)?;
    let directories = match u16_at(optional, 0)? {
        0x10b => 96,
        0x20b => 112,
        _ => return None,
    };
    let table = part(pe, 24 + optional_size, count * 40)?;
    let sections = table.as_chunks::<40>().0.iter().map(|header| {
        let (size, address, raw_size, raw) = (u32_at(header, 8)?, u32_at(header, 12)?, u32_at(header, 16)?, u32_at(header, 20)?);
        Some(Section { address, size: size.max(raw_size), raw: raw as usize, raw_size: raw_size as usize })
    });
    let library = Library { file, sections: sections.collect::<Option<_>>()? };

    let mut found = HashMap::new();
    // The third directory is the resources'.
    let resources = if u32_at(optional, directories - 4)? > 2 { u32_at(optional, directories + 16)? } else { 0 };
    if resources == 0 {
        return Some(found);
    }
    let tree = library.from(resources)?;
    for (kind, names) in entries(tree, 0)? {
        if kind != RT_RCDATA {
            continue;
        }
        for (id, languages) in entries(tree, folder(names)?)? {
            if id & HIGH_BIT != 0 || found.contains_key(&id) {
                continue;
            }
            let Some(&(_, leaf)) = entries(tree, folder(languages)?)?.first() else { continue };
            let leaf = tree.get(leaf as usize..)?;
            found.insert(id, part(library.from(u32_at(leaf, 0)?)?, 0, u32_at(leaf, 4)? as usize)?);
        }
    }
    Some(found)
}

/// Makes the smallest libraries there can be, in memory.
#[cfg(test)]
pub mod maker {
    const PE: usize = 0x80;
    const ADDRESS: u32 = 0x1000;
    const HIGH: u32 = 1 << 31;

    /// A library with `resources` of `(kind, id, data)`, sorted, in the 32 or the 64 bit form.
    pub fn library(wide: bool, resources: &[(u32, u32, &[u8])]) -> Vec<u8> {
        let mut kinds: Vec<u32> = resources.iter().map(|resource| resource.0).collect();
        kinds.dedup();
        let words = |list: &[u32]| list.iter().flat_map(|word| word.to_le_bytes()).collect::<Vec<u8>>();
        // A folder's header is four words, of which the last holds how many numbered entries there are.
        let head = |count: usize| [0, 0, 0, (count as u32) << 16];
        let names_at = 16 + 8 * kinds.len();
        let languages_at = names_at + 16 * kinds.len() + 8 * resources.len();
        let leaves_at = languages_at + 24 * resources.len();
        let data_at = leaves_at + 16 * resources.len();
        let (mut top, mut names, mut languages, mut leaves, mut data) = (head(kinds.len()).to_vec(), vec![], vec![], vec![], vec![]);
        let mut place = 0;
        for &kind in &kinds {
            top.extend([kind, HIGH | (names_at + 4 * names.len()) as u32]);
            let own: Vec<_> = resources.iter().filter(|resource| resource.0 == kind).collect();
            names.extend(head(own.len()));
            for (_, id, bytes) in own {
                names.extend([*id, HIGH | (languages_at + 24 * place) as u32]);
                languages.extend(head(1));
                languages.extend([1033, (leaves_at + 16 * place) as u32]);
                leaves.extend([ADDRESS + (data_at + data.len()) as u32, bytes.len() as u32, 0, 0]);
                data.extend_from_slice(bytes);
                place += 1;
            }
        }
        let section = [words(&top), words(&names), words(&languages), words(&leaves), data].concat();

        let directories = if wide { 112 } else { 96 };
        let optional_size = directories + 16 * 8;
        let raw = (PE + 24 + optional_size + 40).next_multiple_of(0x200);
        let mut file = vec![0; raw];
        let mut put = |at: usize, bytes: &[u8]| file[at..at + bytes.len()].copy_from_slice(bytes);
        put(0, b"MZ");
        put(0x3c, &(PE as u32).to_le_bytes());
        put(PE, b"PE\0\0");
        put(PE + 6, &1u16.to_le_bytes());
        put(PE + 20, &(optional_size as u16).to_le_bytes());
        let optional = PE + 24;
        put(optional, &(if wide { 0x20bu16 } else { 0x10b }).to_le_bytes());
        put(optional + directories - 4, &16u32.to_le_bytes());
        put(optional + directories + 16, &words(&[ADDRESS, section.len() as u32]));
        put(optional + optional_size + 8, &words(&[section.len() as u32, ADDRESS, section.len() as u32, raw as u32]));
        file.extend(section);
        file
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(wide: bool) -> Vec<u8> {
        maker::library(wide, &[(10, 255, b"DXBC first"), (10, 280, b"DXBC second, a little longer"), (10, HIGH_BIT | 7, b"named"), (16, 1, b"version")])
    }

    #[test]
    fn numbered_raw_data_is_found_in_both_forms() {
        for wide in [false, true] {
            let file = sample(wide);
            let found = raw_data(&file).unwrap();
            assert_eq!(found, HashMap::from([(255, &b"DXBC first"[..]), (280, b"DXBC second, a little longer")]));
        }
        assert_eq!(raw_data(&maker::library(true, &[(16, 1, b"version")])), Some(HashMap::new()));
    }

    #[test]
    fn other_files_and_cut_ones_are_refused() {
        for file in [&b""[..], b"M", b"PK\x03\x04 a zip archive", &[0; 4096], &[0xff; 4096]] {
            assert_eq!(raw_data(file), None);
        }
        for wide in [false, true] {
            let file = sample(wide);
            for length in 0..file.len() - b"version".len() {
                assert_eq!(raw_data(&file[..length]), None, "cut to {length} of {}", file.len());
            }
        }
    }

    /// Anything may come out, as long as nothing ends the app: tests check every sum for overflow.
    #[test]
    fn no_changed_byte_or_word_ends_the_app() {
        for wide in [false, true] {
            let file = sample(wide);
            for at in 0..file.len() {
                for value in [0, 1, 0x7f, 0x80, 0xff] {
                    let mut changed = file.clone();
                    changed[at] = value;
                    let _ = raw_data(&changed);
                }
            }
            for at in 0..file.len() - 3 {
                for value in [0, HIGH_BIT, u32::MAX, u32::MAX - 15, file.len() as u32] {
                    let mut changed = file.clone();
                    changed[at..at + 4].copy_from_slice(&value.to_le_bytes());
                    let _ = raw_data(&changed);
                }
            }
        }
    }
}
