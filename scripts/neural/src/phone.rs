//! RIFE over frames the player's OpenGL drew into shared buffers, leaving the frames it makes in others for OpenGL to show.
//! No frame passes through the processor. The calls here are the player's and never wait for the card, except for an input
//! that is still being looked at; the work is done by the thread of `line.rs`.

use std::os::fd::{AsRawFd as _, FromRawFd as _, OwnedFd};
use std::path::Path;
use std::time::Duration;

use ash::vk;

use crate::card::{Card, PICTURE, Picture, Result, fail, view};
use crate::egl::{Buffer as Shared, Egl, GPU_DATA_BUFFER, Image as EglImage};
use crate::line::{Line, Painter};
use crate::network::Network;

/// Source frames' pictures: the two being compared, those of the next two frames while the card is behind, and one the
/// player draws into. `FrameMaker` in the app has the same number.
pub const INPUTS: usize = 5;

/// A picture whose memory is a buffer OpenGL draws into or from.
struct SharedPicture {
    device: ash::Device,
    buffer: Shared,
    memory: vk::DeviceMemory,
    picture: Picture,
}

impl Drop for SharedPicture {
    fn drop(&mut self) {
        // SAFETY: the card was waited for by whoever used the picture, and what was never made is null.
        unsafe {
            self.device.destroy_image_view(self.picture.view, None);
            self.device.destroy_image(self.picture.image, None);
            self.device.free_memory(self.memory, None);
        }
    }
}

/// What the thread owns. The card goes first: it draws into the pictures.
struct Studio {
    card: Card,
    _pictures: Vec<SharedPicture>,
    _entry: ash::Entry,
}

// SAFETY: the pictures' buffers are only counted references here, and one thread at a time has it.
unsafe impl Send for Studio {}

impl Painter for Studio {
    type Fence = OwnedFd;

    fn push(&mut self, input: usize, prime: bool, tier: usize) -> Result<bool> {
        self.card.push(input, prime, tier)
    }

    fn draw(&mut self, output: usize, t: f32) -> Result<()> {
        self.card.draw(output, t)
    }

    fn rested(&mut self) -> Duration {
        self.card.rested()
    }

    fn wait(fence: OwnedFd) -> Result<()> {
        #[repr(C)]
        struct Poll {
            descriptor: i32,
            wanted: i16,
            found: i16,
        }
        unsafe extern "C" {
            fn poll(list: *mut Poll, count: std::ffi::c_ulong, milliseconds: i32) -> i32;
        }
        const POLLIN: i16 = 1;
        let mut asked = Poll { descriptor: fence.as_raw_fd(), wanted: POLLIN, found: 0 };
        for _ in 0..20 {
            // SAFETY: one entry, for a descriptor that is open.
            if unsafe { poll(&mut asked, 1, 100) } > 0 {
                return if asked.found & POLLIN != 0 { Ok(()) } else { Err("OpenGL's fence is broken".into()) };
            }
        }
        Err("OpenGL didn't finish a frame".into())
    }
}

/// What the player's thread keeps of a shared picture: its texture, and the buffer until that is gone.
struct Texture {
    buffer: *const Shared,
    made: Option<(u32, EglImage)>,
}

pub struct Engine {
    textures: Vec<Texture>,
    egl: Option<Egl>,
    line: Line<Studio>,
}

struct Maker<'a> {
    instance: &'a ash::Instance,
    device: &'a ash::Device,
    physical: vk::PhysicalDevice,
    size: (u32, u32),
}

impl Maker<'_> {
    /// What the buffer of a picture that a program writes into must be made for, or None on a driver that has no such thing.
    unsafe fn written_usage(&self) -> Option<u64> {
        // SAFETY: the structures chained belong to an extension that is on.
        unsafe {
            let mut external = vk::PhysicalDeviceExternalImageFormatInfo::default().handle_type(vk::ExternalMemoryHandleTypeFlags::ANDROID_HARDWARE_BUFFER_ANDROID);
            let info = vk::PhysicalDeviceImageFormatInfo2::default()
                .format(PICTURE)
                .ty(vk::ImageType::TYPE_2D)
                .tiling(vk::ImageTiling::OPTIMAL)
                .usage(vk::ImageUsageFlags::STORAGE)
                .push_next(&mut external);
            let mut wanted = vk::AndroidHardwareBufferUsageANDROID::default();
            let mut found = vk::ImageFormatProperties2::default().push_next(&mut wanted);
            self.instance.get_physical_device_image_format_properties2(self.physical, &info, &mut found).ok()?;
            let largest = found.image_format_properties.max_extent;
            (largest.width >= self.size.0 && largest.height >= self.size.1).then_some(wanted.android_hardware_buffer_usage | GPU_DATA_BUFFER)
        }
    }

    unsafe fn shared(&self, usage: vk::ImageUsageFlags, more: u64) -> Result<SharedPicture> {
        let (width, height) = self.size;
        let picture = Picture { image: vk::Image::null(), view: vk::ImageView::null() };
        let mut made = SharedPicture { device: self.device.clone(), buffer: Shared::new(width, height, more)?, memory: vk::DeviceMemory::null(), picture };
        // SAFETY: every handle is made here before it is used, and `made` frees them when a later step fails.
        unsafe {
            let buffers = ash::android::external_memory_android_hardware_buffer::Device::new(self.instance, self.device);
            let mut format = vk::AndroidHardwareBufferFormatPropertiesANDROID::default();
            let mut properties = vk::AndroidHardwareBufferPropertiesANDROID::default().push_next(&mut format);
            buffers.get_android_hardware_buffer_properties(made.buffer.0.cast(), &mut properties).map_err(fail("shared picture"))?;
            let (size, types) = (properties.allocation_size, properties.memory_type_bits);
            let needed = if usage.contains(vk::ImageUsageFlags::STORAGE) { vk::FormatFeatureFlags::STORAGE_IMAGE } else { vk::FormatFeatureFlags::empty() };
            if format.format != PICTURE || !format.format_features.contains(needed) {
                return Err("the driver doesn't share pictures the way they are used".into());
            }
            let mut external = vk::ExternalMemoryImageCreateInfo::default().handle_types(vk::ExternalMemoryHandleTypeFlags::ANDROID_HARDWARE_BUFFER_ANDROID);
            let info = vk::ImageCreateInfo::default()
                .image_type(vk::ImageType::TYPE_2D)
                .format(PICTURE)
                .extent(vk::Extent3D { width, height, depth: 1 })
                .mip_levels(1)
                .array_layers(1)
                .samples(vk::SampleCountFlags::TYPE_1)
                .usage(usage)
                .push_next(&mut external);
            made.picture.image = self.device.create_image(&info, None).map_err(fail("shared image"))?;
            let kinds = self.instance.get_physical_device_memory_properties(self.physical);
            let fits = |wanted| (0..kinds.memory_type_count).find(|&at| types & (1 << at) != 0 && kinds.memory_types[at as usize].property_flags.contains(wanted));
            let kind = fits(vk::MemoryPropertyFlags::DEVICE_LOCAL).or_else(|| fits(vk::MemoryPropertyFlags::empty())).ok_or("no memory for a shared picture")?;
            let mut import = vk::ImportAndroidHardwareBufferInfoANDROID::default().buffer(made.buffer.0.cast());
            let mut dedicated = vk::MemoryDedicatedAllocateInfo::default().image(made.picture.image);
            let allocate = vk::MemoryAllocateInfo::default().allocation_size(size).memory_type_index(kind).push_next(&mut import).push_next(&mut dedicated);
            made.memory = self.device.allocate_memory(&allocate, None).map_err(fail("shared memory"))?;
            self.device.bind_image_memory(made.picture.image, made.memory, 0).map_err(fail("bind shared image"))?;
            if usage.intersects(vk::ImageUsageFlags::STORAGE | vk::ImageUsageFlags::SAMPLED) {
                made.picture.view = view(self.device, made.picture.image)?;
            }
        }
        Ok(made)
    }
}

impl Engine {
    /// `tiers` are the shorter sides the network may look at the frames in, the largest first; it starts with that one.
    /// Compiles the network's programs, which takes seconds the first time, so it isn't called on the player's thread.
    pub fn new(size: (u32, u32), tiers: &[u32], outputs: usize, cache: &Path) -> Result<Self> {
        let network = Network::open(cache)?;
        if network.handles.shares == 0 {
            return Err("the graphics driver doesn't share pictures with OpenGL".into());
        }
        // SAFETY: every handle is made here and goes to `Studio`, which keeps the loader and frees them in order.
        unsafe {
            let entry = ash::Entry::load().map_err(fail("no Vulkan"))?;
            let (instance, device) = Card::device(&entry, &network);
            let maker = Maker { instance: &instance, device: &device, physical: network.handles.physical, size };
            let many = |count: usize, usage, more| (0..count).map(|_| maker.shared(usage, more)).collect::<Result<Vec<_>>>();
            let mut pictures = many(INPUTS, vk::ImageUsageFlags::SAMPLED, 0)?;
            let written = maker.written_usage().and_then(|more| many(outputs, vk::ImageUsageFlags::STORAGE, more).ok());
            let copied = written.is_none();
            pictures.extend(match written {
                Some(made) => made,
                None => many(outputs, vk::ImageUsageFlags::TRANSFER_DST, 0)?,
            });
            let all: Vec<Picture> = pictures.iter().map(|shared| shared.picture).collect();
            let (inputs, made) = all.split_at(INPUTS);
            let mut card = Card::new(&instance, device.clone(), network, size, tiers, inputs.to_vec(), made.to_vec(), !copied, true)?;
            let lightest = tiers.len() - 1;
            let (source, drawn) = card.warm(lightest)?;
            // The buffers don't move with the list, whose memory stays where it is.
            let textures = pictures.iter().map(|shared| Texture { buffer: &raw const shared.buffer, made: None }).collect();
            let mut line = Line::new(Studio { card, _pictures: pictures, _entry: entry }, INPUTS, outputs, tiers.len())?;
            line.measured(lightest, source, drawn);
            Ok(Self { textures, egl: None, line })
        }
    }

    /// The OpenGL textures of the shared pictures: the inputs, then the outputs. On the player's thread.
    pub fn attach(&mut self) -> Result<Vec<u32>> {
        let egl = Egl::current()?;
        self.egl = Some(egl);
        let mut names = Vec::new();
        for texture in &mut self.textures {
            // SAFETY: the thread of `line`, which is still there, keeps the pictures.
            let made = egl.texture(unsafe { &*texture.buffer })?;
            texture.made = Some(made);
            names.push(made.0);
        }
        Ok(names)
    }

    pub fn detach(&mut self) {
        let Some(egl) = self.egl.take() else { return };
        for (texture, image) in self.textures.iter_mut().filter_map(|texture| texture.made.take()) {
            egl.forget(texture, image);
        }
    }

    pub fn select(&mut self, tier: usize) -> bool {
        self.line.select(tier)
    }

    /// False when the card is so far behind that it still looks at `input`. The player's thread waits for it, so not for long.
    pub fn claim(&mut self, input: usize) -> Result<bool> {
        self.line.claim(input % INPUTS, Duration::from_millis(40))
    }

    pub fn push(&mut self, input: usize, prime: bool) -> Result<u64> {
        let egl = self.egl.ok_or("not attached")?;
        // SAFETY: the descriptor is new and nobody else's.
        let fence = egl.fence().map(|fd| unsafe { OwnedFd::from_raw_fd(fd) });
        self.line.push(input % INPUTS, fence, prime)
    }

    pub fn draw(&mut self, t: f32) -> Result<Option<usize>> {
        self.line.draw(t)
    }

    pub fn cost(&self, tier: usize, made: f32) -> Option<u64> {
        self.line.cost(tier, made)
    }

    pub fn ready(&self, output: usize) -> bool {
        self.line.ready(output)
    }

    pub fn give(&mut self, output: usize) {
        self.line.give(output);
    }

    pub fn cut(&self, number: u64) -> bool {
        self.line.cut(number)
    }
}
