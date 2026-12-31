//! dxbc-spirv, linked in with the `translate` feature. `translate/bridge.cpp` is its other side: change both together.

unsafe extern "C" {
    fn lsfg_translate(data: *const u8, size: usize, count: *mut usize) -> *mut u32;
    fn lsfg_free(words: *mut u32);
}

/// DXBC to SPIR-V that flushes denormal numbers, as the PC makes it for a phone. The thread group size is still given by
/// reference: see `spirv::write_out_group_size`.
pub fn translate(dxbc: &[u8]) -> Result<Vec<u32>, String> {
    let mut count = 0;
    // SAFETY: the pointer and length are of a live slice, and `count` is written only with a result.
    let words = unsafe { lsfg_translate(dxbc.as_ptr(), dxbc.len(), &mut count) };
    if words.is_null() {
        return Err("a shader couldn't be translated".into());
    }
    // SAFETY: `words` holds `count` of them until it is given back, once, right after.
    unsafe {
        let copy = std::slice::from_raw_parts(words, count).to_vec();
        lsfg_free(words);
        Ok(copy)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spirv;

    /// `cs_5_0` in words, of our own making: reads one texture through one sampler, adds a constant and writes the sum.
    #[rustfmt::skip]
    fn shader(groups: [u32; 3]) -> Vec<u8> {
        const HALF: u32 = 0x3f00_0000;
        let mut code = vec![
            0x0005_0050, 0,
            0x0100_086a, // dcl_globalFlags refactoringAllowed
            0x0400_0059, 0x0020_8e46, 0, 1, // dcl_constantbuffer cb0[1]
            0x0300_005a, 0x0010_6000, 0, // dcl_sampler s0
            0x0400_1858, 0x0010_7000, 0, 0x5555, // dcl_resource_texture2d t0
            0x0400_189c, 0x0011_e000, 0, 0x1111, // dcl_uav_typed_texture2d (unorm) u0
            0x0200_005f, 0x0002_0032, // dcl_input vThreadID.xy
            0x0200_0068, 1, // dcl_temps 1
            0x0400_009b, groups[0], groups[1], groups[2], // dcl_thread_group
            // sample_l r0, l(0.5, 0.5, 0, 0), t0, s0, l(0)
            0x9000_0048, 0x8000_00c2, 0x0015_5543, 0x0010_00f2, 0, 0x0000_4002, HALF, HALF, 0, 0, 0x0010_7e46, 0, 0x0010_6000, 0, 0x0000_4001, 0,
            0x0800_0000, 0x0010_00f2, 0, 0x0010_0e46, 0, 0x0020_8e46, 0, 0, // add r0, r0, cb0[0]
            0x0600_00a4, 0x0011_e0f2, 0, 0x0002_0546, 0x0010_0e46, 0, // store_uav_typed u0, vThreadID.xyyy, r0
            0x0100_003e, // ret
        ];
        code[1] = code.len() as u32;
        let chunks: [(&[u8; 4], &[u32]); 3] = [(b"ISGN", &[0, 8]), (b"OSGN", &[0, 8]), (b"SHEX", &code)];
        let (mut body, mut offsets) = (Vec::new(), Vec::new());
        for (tag, words) in chunks {
            offsets.push((32 + 4 * chunks.len() + body.len()) as u32);
            body.extend_from_slice(tag);
            body.extend([4 * words.len() as u32].iter().chain(words).flat_map(|word| word.to_le_bytes()));
        }
        let size = (32 + 4 * chunks.len() + body.len()) as u32;
        // The hash after the tag isn't looked at.
        let head = [0, 0, 0, 0, 1, size, chunks.len() as u32].into_iter().chain(offsets).flat_map(u32::to_le_bytes);
        b"DXBC".iter().copied().chain(head).chain(body).collect()
    }

    #[test]
    fn a_shader_is_translated_as_the_phone_needs_it() {
        for groups in [[8, 8, 1], [64, 32, 1], [1, 1, 1]] {
            let mut words = translate(&shader(groups)).unwrap();
            assert!(spirv::only_flushes(&words).is_ok());
            assert_eq!(spirv::bindings(&words).unwrap().into_iter().collect::<Vec<_>>(), [0, 16, 32, 48]);
            assert_eq!(spirv::write_out_group_size(&mut words), Ok(groups));
        }
    }

    #[test]
    fn what_is_no_shader_is_refused() {
        let whole = shader([8, 8, 1]);
        for bytes in [&b""[..], b"DXBC", b"DXBC and no more", &whole[..whole.len() / 2]] {
            assert!(translate(bytes).is_err());
        }
    }
}
