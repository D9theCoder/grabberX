//! How long the card takes over what is asked of it, which shows that it slows down before a frame comes late.

use ash::vk;

use crate::vulkan::{Result, fail};

/// What lies between two readings of a clock that starts again after `bits` bits and ticks every `period` nanoseconds.
fn elapsed([start, end]: [u64; 2], bits: u32, period: f32) -> u64 {
    let mask = if bits >= 64 { u64::MAX } else { (1 << bits) - 1 };
    ((end.wrapping_sub(start) & mask) as f64 * f64::from(period)) as u64
}

pub struct Stopwatch {
    readings: vk::QueryPool,
    bits: u32,
    period: f32,
}

impl Stopwatch {
    /// Times `count` pieces of work at once. None on a card whose queue has no clock, `bits` being how far it counts.
    ///
    /// # Safety
    /// `device` is live and `destroy` is called before it goes.
    pub unsafe fn new(device: &ash::Device, count: usize, bits: u32, period: f32) -> Result<Option<Self>> {
        if bits == 0 || period <= 0.0 {
            return Ok(None);
        }
        let info = vk::QueryPoolCreateInfo::default().query_type(vk::QueryType::TIMESTAMP).query_count(2 * count as u32);
        // SAFETY: as the caller says.
        let readings = unsafe { device.create_query_pool(&info, None) }.map_err(fail("timestamps"))?;
        Ok(Some(Self { readings, bits, period }))
    }

    /// # Safety
    /// `command` is recording, and the card is done with piece `at`.
    pub unsafe fn start(&self, device: &ash::Device, command: vk::CommandBuffer, at: usize) {
        let first = 2 * at as u32;
        // SAFETY: as the caller says. Not at the top of the pipe, which would count the wait for OpenGL too.
        unsafe {
            device.cmd_reset_query_pool(command, self.readings, first, 2);
            device.cmd_write_timestamp(command, vk::PipelineStageFlags::COMPUTE_SHADER, self.readings, first);
        }
    }

    /// # Safety
    /// `command` is recording, after `start`.
    pub unsafe fn stop(&self, device: &ash::Device, command: vk::CommandBuffer, at: usize) {
        // SAFETY: as the caller says.
        unsafe { device.cmd_write_timestamp(command, vk::PipelineStageFlags::BOTTOM_OF_PIPE, self.readings, 2 * at as u32 + 1) };
    }

    /// Nanoseconds piece `at` took.
    ///
    /// # Safety
    /// The card is done with the piece, whose `start` and `stop` it ran.
    pub unsafe fn read(&self, device: &ash::Device, at: usize) -> Option<u64> {
        let mut readings = [0u64; 2];
        // SAFETY: as the caller says.
        unsafe { device.get_query_pool_results(self.readings, 2 * at as u32, &mut readings, vk::QueryResultFlags::TYPE_64) }.ok()?;
        Some(elapsed(readings, self.bits, self.period))
    }

    /// # Safety
    /// The card no longer uses it.
    pub unsafe fn destroy(&self, device: &ash::Device) {
        // SAFETY: as the caller says.
        unsafe { device.destroy_query_pool(self.readings, None) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clock_that_starts_again_still_tells_the_time() {
        for bits in [36, 48, 64] {
            let last = if bits == 64 { u64::MAX } else { (1 << bits) - 1 };
            assert_eq!(elapsed([100, 350], bits, 1.0), 250);
            assert_eq!(elapsed([last - 49, 200], bits, 1.0), 250);
            assert_eq!(elapsed([0, 192], bits, 52.083_332), 9_999);
        }
    }
}
