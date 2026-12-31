//! What a graphics card can do, asked before anything is built on it, so that a phone LSFG can't run on says why instead
//! of drawing nonsense. What is decided from the answers is decided without the card, and tested that way.

use std::ffi::CStr;

use ash::vk;
use ash::vk::FormatFeatureFlags2 as Features;

use crate::plan::Format;

pub type Result<T> = std::result::Result<T, String>;

pub fn fail<E: std::fmt::Debug>(what: &'static str) -> impl Fn(E) -> String {
    move |error| format!("{what}: {error:?}")
}

/// What the shaders and the formats of their textures need, by the names Vulkan gives them.
pub const REQUIRED: [&str; 4] = ["shaderStorageImageWriteWithoutFormat", "shaderStorageImageExtendedFormats", "vulkanMemoryModel", "bufferDeviceAddress"];

/// The first of [`REQUIRED`] that isn't there.
pub fn missing(found: [vk::Bool32; 4]) -> Option<&'static str> {
    REQUIRED.into_iter().zip(found).find_map(|(name, found)| (found == vk::FALSE).then_some(name))
}

/// The first queue family that can do all of `wanted`.
pub fn queue_family(families: &[vk::QueueFamilyProperties], wanted: vk::QueueFlags) -> Option<u32> {
    families.iter().position(|family| family.queue_count > 0 && family.queue_flags.contains(wanted)).map(|at| at as u32)
}

const SAMPLED_AND_WRITTEN: Features =
    Features::from_raw(Features::SAMPLED_IMAGE.as_raw() | Features::SAMPLED_IMAGE_FILTER_LINEAR.as_raw() | Features::STORAGE_WRITE_WITHOUT_FORMAT.as_raw());

/// What each texture of the plan may be stored as, best first. The later ones hold at least as much.
fn candidates(format: Format) -> &'static [vk::Format] {
    match format {
        Format::Rgba8 => &[vk::Format::R8G8B8A8_UNORM],
        Format::R8 => &[vk::Format::R8_UNORM, vk::Format::R8G8B8A8_UNORM],
        Format::Rgba16F => &[vk::Format::R16G16B16A16_SFLOAT, vk::Format::R32G32B32A32_SFLOAT],
        Format::R16F => &[vk::Format::R16_SFLOAT, vk::Format::R16G16B16A16_SFLOAT, vk::Format::R32G32B32A32_SFLOAT],
        Format::Rg16F => &[vk::Format::R16G16_SFLOAT, vk::Format::R16G16B16A16_SFLOAT, vk::Format::R32G32B32A32_SFLOAT],
    }
}

/// The first format for `format` that shaders can write, and read smoothed.
pub fn usable(format: Format, features: impl Fn(vk::Format) -> Features) -> Result<vk::Format> {
    let found = candidates(format).iter().copied().find(|&candidate| features(candidate).contains(SAMPLED_AND_WRITTEN));
    found.ok_or_else(|| format!("the graphics card can't both write and read {format:?} pictures"))
}

/// The features of a card below Vulkan 1.3, which doesn't say apart whether a shader may write a format without naming
/// it. `shaderStorageImageWriteWithoutFormat`, which LSFG needs anyway, promises that for all of [`candidates`].
pub fn from_older(features: vk::FormatFeatureFlags) -> Features {
    // The older flags are the lower half of the newer ones.
    let features = Features::from_raw(features.as_raw().into());
    if features.contains(Features::STORAGE_IMAGE) { features | Features::STORAGE_WRITE_WITHOUT_FORMAT } else { features }
}

/// # Safety
/// `physical` belongs to `instance`, and `version` is one both were made for, 1.1 or newer.
pub unsafe fn format_features(instance: &ash::Instance, physical: vk::PhysicalDevice, version: u32, format: vk::Format) -> Features {
    // SAFETY: the caller's promise; the structure chained exists since the version asked for.
    unsafe {
        if version < vk::API_VERSION_1_3 {
            return from_older(instance.get_physical_device_format_properties(physical, format).optimal_tiling_features);
        }
        let mut detailed = vk::FormatProperties3::default();
        instance.get_physical_device_format_properties2(physical, format, &mut vk::FormatProperties2::default().push_next(&mut detailed));
        detailed.optimal_tiling_features
    }
}

/// Whether shaders may write straight into a shared picture of format `wanted`, by what the driver says of the buffer it was
/// given: the format it sees in it, or none where only the driver knows it, and what may be done with that.
#[allow(dead_code)]
pub fn drawable(wanted: vk::Format, seen: vk::Format, features: vk::FormatFeatureFlags) -> bool {
    seen == wanted && features.contains(vk::FormatFeatureFlags::STORAGE_IMAGE)
}

pub fn has(available: &[vk::ExtensionProperties], name: &CStr) -> bool {
    available.iter().any(|extension| extension.extension_name_as_c_str() == Ok(name))
}

/// The version of Vulkan to ask for: the newest there is, up to the newest this was written for.
pub fn instance_version(entry: &ash::Entry) -> Result<u32> {
    // SAFETY: a plain question to a loaded library.
    let version = unsafe { entry.try_enumerate_instance_version() }.map_err(fail("Vulkan"))?.unwrap_or(vk::API_VERSION_1_0);
    if version < vk::API_VERSION_1_1 {
        return Err("Vulkan is too old here for LSFG".into());
    }
    Ok(version.min(vk::API_VERSION_1_3))
}

/// An opened card and what was found out about it.
pub struct Card {
    pub device: ash::Device,
    /// The version that may be used with it.
    pub version: u32,
    pub null_descriptors: bool,
}

/// Opens the card with one queue of `family`, the extensions `needed`, and only the features LSFG uses.
///
/// # Safety
/// `physical` belongs to `instance`, which was made for `instance_version`, and `family` to `physical`.
pub unsafe fn open(instance: &ash::Instance, instance_version: u32, physical: vk::PhysicalDevice, family: u32, needed: &[&'static CStr]) -> Result<Card> {
    // SAFETY: the caller's promise; every structure chained outlives the calls, and exists in this version or is of an
    // extension that is there.
    unsafe {
        let version = instance.get_physical_device_properties(physical).api_version.min(instance_version);
        if version < vk::API_VERSION_1_1 {
            return Err("the graphics card's Vulkan is too old for LSFG".into());
        }
        let available = instance.enumerate_device_extension_properties(physical).map_err(fail("extensions"))?;
        let there = |name| has(&available, name);
        if let Some(missing) = needed.iter().find(|&&name| !there(name)) {
            return Err(format!("the graphics card lacks {}", missing.to_string_lossy()));
        }
        // Part of Vulkan since 1.2; extensions before.
        let core_12 = version >= vk::API_VERSION_1_2;
        let model = core_12 || there(ash::khr::vulkan_memory_model::NAME);
        let address = core_12 || there(ash::khr::buffer_device_address::NAME);
        let half = core_12 || there(ash::khr::shader_float16_int8::NAME);
        // Some shaders have memory of a thread group that starts at zero.
        let zeroed = version >= vk::API_VERSION_1_3 || there(ash::khr::zero_initialize_workgroup_memory::NAME);
        let robust = there(ash::ext::robustness2::NAME);

        let mut models = vk::PhysicalDeviceVulkanMemoryModelFeatures::default();
        let mut addresses = vk::PhysicalDeviceBufferDeviceAddressFeatures::default();
        let mut halves = vk::PhysicalDeviceShaderFloat16Int8Features::default();
        let mut zeroes = vk::PhysicalDeviceZeroInitializeWorkgroupMemoryFeatures::default();
        let mut nulls = vk::PhysicalDeviceRobustness2FeaturesEXT::default();
        let mut found = vk::PhysicalDeviceFeatures2::default();
        if model {
            found = found.push_next(&mut models);
        }
        if address {
            found = found.push_next(&mut addresses);
        }
        if half {
            found = found.push_next(&mut halves);
        }
        if zeroed {
            found = found.push_next(&mut zeroes);
        }
        if robust {
            found = found.push_next(&mut nulls);
        }
        instance.get_physical_device_features2(physical, &mut found);
        let core = found.features;
        let required =
            [core.shader_storage_image_write_without_format, core.shader_storage_image_extended_formats, models.vulkan_memory_model, addresses.buffer_device_address];
        if let Some(name) = missing(required) {
            return Err(format!("the graphics card lacks {name}, which LSFG needs"));
        }
        let (half, zeroed) = (halves.shader_float16 == vk::TRUE, zeroes.shader_zero_initialize_workgroup_memory == vk::TRUE);
        let null_descriptors = nulls.null_descriptor == vk::TRUE;

        let mut names: Vec<&CStr> = needed.to_vec();
        if !core_12 {
            names.extend([ash::khr::vulkan_memory_model::NAME, ash::khr::buffer_device_address::NAME]);
            let useful = [ash::khr::shader_float16_int8::NAME, ash::khr::shader_float_controls::NAME, ash::khr::spirv_1_4::NAME];
            names.extend(useful.into_iter().filter(|&name| there(name)));
        }
        if zeroed && version < vk::API_VERSION_1_3 {
            names.push(ash::khr::zero_initialize_workgroup_memory::NAME);
        }
        let wanted = vk::PhysicalDeviceFeatures::default().shader_storage_image_write_without_format(true).shader_storage_image_extended_formats(true);
        let mut models = vk::PhysicalDeviceVulkanMemoryModelFeatures::default().vulkan_memory_model(true);
        let mut addresses = vk::PhysicalDeviceBufferDeviceAddressFeatures::default().buffer_device_address(true);
        let mut halves = vk::PhysicalDeviceShaderFloat16Int8Features::default().shader_float16(true);
        let mut zeroes = vk::PhysicalDeviceZeroInitializeWorkgroupMemoryFeatures::default().shader_zero_initialize_workgroup_memory(true);
        let mut nulls = vk::PhysicalDeviceRobustness2FeaturesEXT::default().null_descriptor(true);
        let mut wanted = vk::PhysicalDeviceFeatures2::default().features(wanted).push_next(&mut models).push_next(&mut addresses);
        if half {
            wanted = wanted.push_next(&mut halves);
        }
        if zeroed {
            wanted = wanted.push_next(&mut zeroes);
        }
        if null_descriptors {
            names.push(ash::ext::robustness2::NAME);
            wanted = wanted.push_next(&mut nulls);
        }
        let names: Vec<_> = names.into_iter().map(CStr::as_ptr).collect();
        let priority = [1.0];
        let queues = [vk::DeviceQueueCreateInfo::default().queue_family_index(family).queue_priorities(&priority)];
        let info = vk::DeviceCreateInfo::default().queue_create_infos(&queues).enabled_extension_names(&names).push_next(&mut wanted);
        let device = instance.create_device(physical, &info, None).map_err(fail("device"))?;
        Ok(Card { device, version, null_descriptors })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [Format; 5] = [Format::Rgba8, Format::R8, Format::Rgba16F, Format::R16F, Format::Rg16F];

    #[test]
    fn each_missing_feature_is_named() {
        assert_eq!(missing([vk::TRUE; 4]), None);
        for (at, name) in REQUIRED.into_iter().enumerate() {
            let mut found = [vk::TRUE; 4];
            found[at] = vk::FALSE;
            assert_eq!(missing(found), Some(name));
        }
        assert_eq!(missing([vk::FALSE; 4]), Some(REQUIRED[0]));
    }

    /// A phone's first family may be one for copies alone.
    #[test]
    fn the_queue_family_is_found_wherever_it_is() {
        let both = vk::QueueFlags::COMPUTE | vk::QueueFlags::GRAPHICS;
        let family = |queue_flags, queue_count| vk::QueueFamilyProperties { queue_flags, queue_count, ..Default::default() };
        for at in 0..4 {
            let mut families = vec![family(vk::QueueFlags::TRANSFER, 1), family(both, 0), family(vk::QueueFlags::COMPUTE, 2), family(vk::QueueFlags::GRAPHICS, 1)];
            assert_eq!(queue_family(&families, both), None);
            families.insert(at, family(both | vk::QueueFlags::TRANSFER, 1));
            assert_eq!(queue_family(&families, both), Some(at as u32));
        }
        assert_eq!(queue_family(&[], both), None);
    }

    #[test]
    fn a_format_the_card_cannot_use_gives_way_to_a_larger_one() {
        for format in ALL {
            assert_eq!(usable(format, |_| SAMPLED_AND_WRITTEN).unwrap(), candidates(format)[0]);
            assert!(usable(format, |_| Features::empty()).is_err());
            for part in [Features::SAMPLED_IMAGE, Features::SAMPLED_IMAGE_FILTER_LINEAR, Features::STORAGE_WRITE_WITHOUT_FORMAT] {
                let first = candidates(format)[0];
                let answer = usable(format, |asked| if asked == first { SAMPLED_AND_WRITTEN & !part } else { SAMPLED_AND_WRITTEN });
                assert_eq!(answer.ok(), candidates(format).get(1).copied());
            }
        }
    }

    #[test]
    fn a_shared_picture_is_drawn_into_only_if_the_driver_says_so() {
        let (rgba, stores) = (vk::Format::R8G8B8A8_UNORM, vk::FormatFeatureFlags::SAMPLED_IMAGE | vk::FormatFeatureFlags::STORAGE_IMAGE);
        assert!(drawable(rgba, rgba, stores));
        assert!(!drawable(rgba, vk::Format::UNDEFINED, stores));
        assert!(!drawable(rgba, rgba, vk::FormatFeatureFlags::SAMPLED_IMAGE));
    }

    #[test]
    fn an_older_card_is_believed_about_writing_only_if_it_can_store() {
        let sampled = vk::FormatFeatureFlags::SAMPLED_IMAGE | vk::FormatFeatureFlags::SAMPLED_IMAGE_FILTER_LINEAR;
        assert!(from_older(sampled | vk::FormatFeatureFlags::STORAGE_IMAGE).contains(SAMPLED_AND_WRITTEN));
        assert!(!from_older(sampled).contains(Features::STORAGE_WRITE_WITHOUT_FORMAT));
        assert!(!from_older(vk::FormatFeatureFlags::STORAGE_IMAGE).contains(SAMPLED_AND_WRITTEN));
    }
}
