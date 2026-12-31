//! Checks of the shaders dxbc-spirv makes, and the one change they need for a phone, on plain words. A module that isn't
//! whole or says something else than expected is refused, never handed to a driver.

use std::collections::{BTreeSet, HashMap, HashSet};

type Result<T> = std::result::Result<T, String>;

const MAGIC: u32 = 0x0723_0203;
const HEADER: usize = 5;

const OP_EXECUTION_MODE: u32 = 16;
const OP_TYPE_INT: u32 = 21;
const OP_CONSTANT: u32 = 43;
const OP_DECORATE: u32 = 71;
const OP_EXECUTION_MODE_ID: u32 = 331;

const LOCAL_SIZE: u32 = 17;
const LOCAL_SIZE_ID: u32 = 38;
const DENORM_PRESERVE: u32 = 4459;

const BINDING: u32 = 33;
const DESCRIPTOR_SET: u32 = 34;

struct Instruction<'a> {
    at: usize,
    code: u32,
    operands: &'a [u32],
}

/// The module's instructions, each of which lies wholly inside `words`.
fn instructions(words: &[u32]) -> Result<Vec<Instruction<'_>>> {
    if words.len() < HEADER || words[0] != MAGIC {
        return Err("this isn't a shader".into());
    }
    let mut list = Vec::new();
    let mut at = HEADER;
    while let Some(&first) = words.get(at) {
        let end = at + (first >> 16) as usize;
        let Some([_, operands @ ..]) = words.get(at..end) else { return Err(format!("a shader is damaged at word {at}")) };
        list.push(Instruction { at, code: first & 0xffff, operands });
        at = end;
    }
    Ok(list)
}

/// Writes the thread group size into the mode itself, where dxbc-spirv refers to constants. Adreno reads that as one row
/// high and draws only the top of a picture. Both forms are as long, so nothing moves. The module is unchanged on failure.
/// Returns the size, which every entry point must have, and none of it zero.
pub fn write_out_group_size(words: &mut [u32]) -> Result<[u32; 3]> {
    let (mut integers, mut constants) = (HashSet::new(), HashMap::new());
    let (mut found, mut literal) = (Vec::new(), None);
    for Instruction { at, code, operands } in instructions(words)? {
        match (code, operands) {
            (OP_TYPE_INT, &[id, 32, _]) => {
                integers.insert(id);
            }
            (OP_CONSTANT, &[kind, id, value]) if integers.contains(&kind) => {
                constants.insert(id, value);
            }
            (OP_EXECUTION_MODE_ID, &[_, LOCAL_SIZE_ID, x, y, z]) => found.push((at, [x, y, z])),
            (OP_EXECUTION_MODE, &[_, LOCAL_SIZE, x, y, z]) => literal = Some([x, y, z]),
            (OP_EXECUTION_MODE_ID, &[_, LOCAL_SIZE_ID, ..]) | (OP_EXECUTION_MODE, &[_, LOCAL_SIZE, ..]) => {
                return Err(format!("a shader is damaged at word {at}"));
            }
            _ => {}
        }
    }
    // The modes come before the constants they refer to.
    let mut sizes = Vec::new();
    for (at, ids) in found {
        let mut size = [0; 3];
        for (size, id) in size.iter_mut().zip(ids) {
            *size = *constants.get(&id).ok_or("a shader's thread group has no known size")?;
        }
        sizes.push((at, size));
    }
    let size = sizes.last().map(|&(_, size)| size).or(literal).ok_or("a shader has no thread group size")?;
    if literal.iter().chain(sizes.iter().map(|(_, size)| size)).any(|size| size.contains(&0)) {
        return Err("a shader's thread group is empty".into());
    }
    for (at, size) in sizes {
        words[at] = 6 << 16 | OP_EXECUTION_MODE;
        words[at + 2] = LOCAL_SIZE;
        words[at + 3..at + 6].copy_from_slice(&size);
    }
    Ok(size)
}

/// Fails if the module asks to keep denormal numbers, which not every phone's card can.
pub fn only_flushes(words: &[u32]) -> Result<()> {
    let keeps = |instruction: &Instruction| instruction.code == OP_EXECUTION_MODE && instruction.operands.get(1) == Some(&DENORM_PRESERVE);
    if instructions(words)?.iter().any(keeps) { Err("a shader wants to keep denormal numbers".into()) } else { Ok(()) }
}

/// The bindings the module declares, all in set 0.
pub fn bindings(words: &[u32]) -> Result<BTreeSet<u32>> {
    let mut found = BTreeSet::new();
    for instruction in instructions(words)? {
        match (instruction.code, instruction.operands) {
            (OP_DECORATE, &[_, DESCRIPTOR_SET, set]) if set != 0 => return Err(format!("a shader binds something in set {set}")),
            (OP_DECORATE, &[_, BINDING, binding]) => {
                found.insert(binding);
            }
            _ => {}
        }
    }
    Ok(found)
}

/// Assembles small modules of our own.
#[cfg(test)]
pub mod asm {
    use super::*;

    pub fn op(code: u32, operands: &[u32]) -> Vec<u32> {
        [&[(operands.len() as u32 + 1) << 16 | code], operands].concat()
    }

    pub fn module(instructions: &[Vec<u32>]) -> Vec<u32> {
        [vec![MAGIC, 0x0001_0600, 0, 100, 0], instructions.concat()].concat()
    }

    pub fn size_by_id(ids: [u32; 3]) -> Vec<u32> {
        op(OP_EXECUTION_MODE_ID, &[&[1, LOCAL_SIZE_ID], &ids[..]].concat())
    }

    pub fn integer() -> Vec<u32> {
        op(OP_TYPE_INT, &[2, 32, 0])
    }

    pub fn constant(id: u32, value: u32) -> Vec<u32> {
        op(OP_CONSTANT, &[2, id, value])
    }

    pub fn bound(set: u32, binding: u32) -> Vec<u32> {
        [op(OP_DECORATE, &[50 + binding, DESCRIPTOR_SET, set]), op(OP_DECORATE, &[50 + binding, BINDING, binding])].concat()
    }

    /// `[numthreads(8, 4, 1)]` as dxbc-spirv writes it, with `bindings`.
    pub fn shader(bindings: &[u32]) -> Vec<u32> {
        let mut parts = vec![size_by_id([10, 11, 12])];
        parts.extend(bindings.iter().map(|&binding| bound(0, binding)));
        parts.extend([integer(), constant(10, 8), constant(11, 4), constant(12, 1)]);
        module(&parts)
    }

    pub fn keeping_denormals() -> Vec<u32> {
        module(&[op(OP_EXECUTION_MODE, &[1, DENORM_PRESERVE, 32])])
    }
}

#[cfg(test)]
mod tests {
    use super::asm::*;
    use super::*;

    #[test]
    fn the_size_is_written_out_and_nothing_else_changes() {
        let before = shader(&[]);
        let mut words = before.clone();
        assert_eq!(write_out_group_size(&mut words), Ok([8, 4, 1]));
        assert_eq!(words[5..11], [6 << 16 | OP_EXECUTION_MODE, 1, LOCAL_SIZE, 8, 4, 1]);
        assert_eq!((&words[..5], &words[11..]), (&before[..5], &before[11..]));
        let once = words.clone();
        assert_eq!(write_out_group_size(&mut words), Ok([8, 4, 1]), "a second time finds the same");
        assert_eq!(words, once);
    }

    #[test]
    fn a_size_that_is_zero_or_no_32_bit_whole_number_is_refused_and_nothing_changes() {
        let float = op(OP_CONSTANT, &[99, 12, 1]);
        let wide = [op(OP_TYPE_INT, &[3, 64, 0]), op(OP_CONSTANT, &[3, 12, 1, 0])].concat();
        let narrow = [op(OP_TYPE_INT, &[3, 16, 0]), op(OP_CONSTANT, &[3, 12, 1])].concat();
        for third in [Vec::new(), float, wide, narrow, constant(12, 0)] {
            let before = module(&[size_by_id([10, 10, 10]), size_by_id([10, 10, 12]), integer(), constant(10, 8), third]);
            let mut words = before.clone();
            assert!(write_out_group_size(&mut words).is_err());
            assert_eq!(words, before);
        }
        for sizeless in [module(&[]), module(&[op(OP_EXECUTION_MODE, &[1, LOCAL_SIZE, 8, 0, 1])])] {
            assert!(write_out_group_size(&mut sizeless.clone()).is_err());
        }
    }

    #[test]
    fn a_damaged_module_is_refused_and_never_ends_the_app() {
        let short = module(&[op(OP_EXECUTION_MODE_ID, &[1, LOCAL_SIZE_ID, 10])]);
        for damaged in [vec![], vec![MAGIC], vec![0; 32], module(&[vec![OP_CONSTANT]]), module(&[vec![9 << 16 | OP_CONSTANT, 1]]), short] {
            assert!(write_out_group_size(&mut damaged.clone()).is_err());
        }
        let whole = shader(&[0, 16]);
        let try_all = |words: &[u32]| {
            let _ = (only_flushes(words), bindings(words), write_out_group_size(&mut words.to_vec()));
        };
        (0..whole.len()).for_each(|length| try_all(&whole[..length]));
        for at in 0..whole.len() {
            for value in [0, 1, 0xffff, 0xffff_0000, u32::MAX] {
                let mut words = whole.clone();
                words[at] = value;
                try_all(&words);
            }
        }
    }

    #[test]
    fn what_a_shader_binds_and_asks_for_is_read() {
        assert_eq!(bindings(&shader(&[0, 16, 32, 33, 48])).unwrap().into_iter().collect::<Vec<_>>(), [0, 16, 32, 33, 48]);
        assert!(bindings(&module(&[bound(1, 0)])).is_err());
        assert!(only_flushes(&shader(&[])).is_ok() && only_flushes(&keeping_denormals()).is_err());
    }
}
