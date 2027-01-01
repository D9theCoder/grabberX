//! The few pieces of Direct3D 11 compute the frame generator needs.

use std::ffi::c_void;

use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::Fxc::{D3DCompile, D3DDisassemble};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1, ID3DBlob, ID3DInclude};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE, IDXGIAdapter1, IDXGIFactory6};
use windows::core::{PCSTR, s};

pub type Result<T> = std::result::Result<T, String>;

fn fail(what: &'static str) -> impl Fn(windows::core::Error) -> String {
    move |error| format!("{what}: {error}")
}

#[derive(Clone)]
pub struct Tex {
    pub texture: ID3D11Texture2D,
    pub srv: Option<ID3D11ShaderResourceView>,
    pub uav: Option<ID3D11UnorderedAccessView>,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Copy)]
pub enum Edge {
    /// Outside the picture reads as this grey level.
    Border(f32),
    Clamp,
}

pub struct Gpu {
    pub device: ID3D11Device,
    pub context: ID3D11DeviceContext,
    pub adapter: String,
}

impl Gpu {
    /// Card 0 is the fastest there is: a laptop's built-in one cannot keep up.
    pub fn open(index: u32) -> Result<Self> {
        // SAFETY: plain COM calls; every out pointer is a local that lives through the call.
        unsafe {
            let factory: IDXGIFactory6 = CreateDXGIFactory1().map_err(fail("no DXGI"))?;
            let adapter: IDXGIAdapter1 = factory.EnumAdapterByGpuPreference(index, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE).map_err(fail("no graphics card"))?;
            let description = adapter.GetDesc1().map_err(fail("no graphics card"))?.Description;
            let name = String::from_utf16_lossy(&description);
            let (mut device, mut context) = (None, None);
            D3D11CreateDevice(
                &adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_FLAG(0),
                Some(&[D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(fail("cannot use the graphics card"))?;
            Ok(Self { device: device.ok_or("no device")?, context: context.ok_or("no context")?, adapter: name.trim_end_matches('\0').to_owned() })
        }
    }

    fn texture_2d(&self, width: u32, height: u32, format: DXGI_FORMAT, usage: D3D11_USAGE, bind: u32, access: u32) -> Result<ID3D11Texture2D> {
        let description = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: usage,
            BindFlags: bind,
            CPUAccessFlags: access,
            MiscFlags: 0,
        };
        let mut texture = None;
        // SAFETY: the description is complete and the out pointer is a local.
        unsafe { self.device.CreateTexture2D(&description, None, Some(&mut texture)) }.map_err(fail("out of video memory"))?;
        texture.ok_or_else(|| "no texture".into())
    }

    /// A picture shaders can both read and write.
    pub fn texture(&self, width: u32, height: u32, format: DXGI_FORMAT) -> Result<Tex> {
        let (width, height) = (width.max(1), height.max(1));
        let bind = (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_UNORDERED_ACCESS.0) as u32;
        let texture = self.texture_2d(width, height, format, D3D11_USAGE_DEFAULT, bind, 0)?;
        let (mut srv, mut uav) = (None, None);
        // SAFETY: the texture was just made with both bind flags.
        unsafe {
            self.device.CreateShaderResourceView(&texture, None, Some(&mut srv)).map_err(fail("cannot read a texture"))?;
            self.device.CreateUnorderedAccessView(&texture, None, Some(&mut uav)).map_err(fail("cannot write a texture"))?;
        }
        Ok(Tex { texture, srv, uav, width, height })
    }

    /// Where the processor reads a picture the card made.
    pub fn staging(&self, like: &Tex, format: DXGI_FORMAT) -> Result<ID3D11Texture2D> {
        self.texture_2d(like.width, like.height, format, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32)
    }

    pub fn upload(&self, texture: &Tex, bytes: &[u8], pitch: u32) {
        assert!(bytes.len() >= (pitch * texture.height) as usize);
        // SAFETY: the source holds a full row for every row of the texture, checked above.
        unsafe { self.context.UpdateSubresource(&texture.texture, 0, None, bytes.as_ptr().cast::<c_void>(), pitch, 0) };
    }

    /// Waits for the card, then appends `height` rows of `width` bytes to `into`.
    pub fn read(&self, staging: &ID3D11Texture2D, width: u32, height: u32, into: &mut Vec<u8>) -> Result<()> {
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        // SAFETY: a staging texture of at least `width` x `height` bytes, unmapped before returning.
        unsafe {
            self.context.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped)).map_err(fail("cannot read back a frame"))?;
            for row in 0..height {
                let start = mapped.pData.cast::<u8>().add((row * mapped.RowPitch) as usize);
                into.extend_from_slice(std::slice::from_raw_parts(start, width as usize));
            }
            self.context.Unmap(staging, 0);
        }
        Ok(())
    }

    pub fn shader(&self, code: &[u8]) -> Result<ID3D11ComputeShader> {
        let mut shader = None;
        // SAFETY: the slice is the whole shader.
        unsafe { self.device.CreateComputeShader(code, None, Some(&mut shader)) }.map_err(fail("the graphics card refused a shader"))?;
        shader.ok_or_else(|| "no shader".into())
    }

    /// Compiles one of this program's own shaders.
    pub fn compile(&self, source: &str, entry: PCSTR) -> Result<ID3D11ComputeShader> {
        let (mut code, mut errors): (Option<ID3DBlob>, Option<ID3DBlob>) = (None, None);
        // SAFETY: the source outlives the call and both out pointers are locals.
        let made = unsafe {
            D3DCompile(source.as_ptr().cast(), source.len(), PCSTR::null(), None, None::<&ID3DInclude>, entry, s!("cs_5_0"), 0, 0, &mut code, Some(&mut errors))
        };
        if let Err(error) = made {
            let detail = errors.map(|blob| String::from_utf8_lossy(&bytes_of(&blob)).into_owned()).unwrap_or_default();
            return Err(format!("shader build failed: {error} {detail}"));
        }
        self.shader(&bytes_of(&code.ok_or("no shader code")?))
    }

    pub fn sampler(&self, edge: Edge) -> Result<ID3D11SamplerState> {
        let (mode, colour) = match edge {
            Edge::Border(level) => (D3D11_TEXTURE_ADDRESS_BORDER, level),
            Edge::Clamp => (D3D11_TEXTURE_ADDRESS_CLAMP, 0.0),
        };
        let description = D3D11_SAMPLER_DESC {
            Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
            AddressU: mode,
            AddressV: mode,
            AddressW: mode,
            MipLODBias: 0.0,
            MaxAnisotropy: 1,
            ComparisonFunc: D3D11_COMPARISON_NEVER,
            BorderColor: [colour; 4],
            MinLOD: 0.0,
            MaxLOD: f32::MAX,
        };
        let mut sampler = None;
        // SAFETY: the description is complete.
        unsafe { self.device.CreateSamplerState(&description, Some(&mut sampler)) }.map_err(fail("cannot make a sampler"))?;
        sampler.ok_or_else(|| "no sampler".into())
    }

    pub fn constants(&self, size: u32) -> Result<ID3D11Buffer> {
        let description = D3D11_BUFFER_DESC {
            ByteWidth: size,
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
            StructureByteStride: 0,
        };
        let mut buffer = None;
        // SAFETY: the description is complete.
        unsafe { self.device.CreateBuffer(&description, None, Some(&mut buffer)) }.map_err(fail("cannot make a buffer"))?;
        buffer.ok_or_else(|| "no buffer".into())
    }

    pub fn set_constants<T: Copy>(&self, buffer: &ID3D11Buffer, value: &T) {
        // SAFETY: the buffer was made with the size of `T`.
        unsafe { self.context.UpdateSubresource(buffer, 0, None, std::ptr::from_ref(value).cast(), 0, 0) };
    }

    pub fn run(&self, pass: &Pass) {
        const NO_INPUTS: [Option<ID3D11ShaderResourceView>; 16] = [const { None }; 16];
        const NO_OUTPUTS: [Option<ID3D11UnorderedAccessView>; 8] = [const { None }; 8];
        let mut outputs = NO_OUTPUTS;
        outputs[..pass.outputs.len()].clone_from_slice(&pass.outputs);
        // SAFETY: every slice and array outlives the calls that read it.
        unsafe {
            // A texture the last pass read cannot be bound for writing until it is unbound.
            self.context.CSSetShaderResources(0, Some(&NO_INPUTS));
            self.context.CSSetUnorderedAccessViews(0, 8, Some(outputs.as_ptr()), None);
            self.context.CSSetShaderResources(0, Some(&pass.inputs));
            self.context.CSSetSamplers(0, Some(&pass.samplers));
            self.context.CSSetConstantBuffers(0, Some(&pass.constants));
            self.context.CSSetShader(&pass.shader, None);
            self.context.Dispatch(pass.groups.0, pass.groups.1, 1);
        }
    }

    /// Makes a picture shaders write black.
    pub fn clear(&self, texture: &Tex) {
        let Some(uav) = &texture.uav else { return };
        // SAFETY: the view is live, and no pass has it bound for reading when the next one starts.
        unsafe { self.context.ClearUnorderedAccessViewFloat(uav, &[0.0; 4]) };
    }

    pub fn copy(&self, to: &ID3D11Texture2D, from: &Tex) {
        // SAFETY: both textures have the same size and format.
        unsafe { self.context.CopyResource(to, &from.texture) };
    }

    pub fn timer(&self) -> Result<Timer> {
        let query = |kind| {
            let mut query = None;
            // SAFETY: the description is complete.
            unsafe { self.device.CreateQuery(&D3D11_QUERY_DESC { Query: kind, MiscFlags: 0 }, Some(&mut query)) }.map_err(fail("cannot time the card"))?;
            query.ok_or_else(|| "no query".to_owned())
        };
        Ok(Timer { disjoint: query(D3D11_QUERY_TIMESTAMP_DISJOINT)?, start: query(D3D11_QUERY_TIMESTAMP)?, end: query(D3D11_QUERY_TIMESTAMP)? })
    }

    /// The seconds the card spends on `work`, waited for.
    pub fn time(&self, timer: &Timer, work: impl FnOnce()) -> f64 {
        // SAFETY: each query is ended once before it is read, into a value of the size its kind writes.
        unsafe {
            self.context.Begin(&timer.disjoint);
            self.context.End(&timer.start);
            work();
            self.context.End(&timer.end);
            self.context.End(&timer.disjoint);
            let mut clock = D3D11_QUERY_DATA_TIMESTAMP_DISJOINT::default();
            while clock.Frequency == 0 {
                let size = size_of_val(&clock) as u32;
                self.context.GetData(&timer.disjoint, Some(std::ptr::from_mut(&mut clock).cast()), size, 0).ok();
            }
            let stamp = |query| {
                let mut ticks = 0u64;
                while ticks == 0 {
                    self.context.GetData(query, Some(std::ptr::from_mut(&mut ticks).cast()), 8, 0).ok();
                }
                ticks
            };
            stamp(&timer.end).saturating_sub(stamp(&timer.start)) as f64 / clock.Frequency as f64
        }
    }

    pub fn flush(&self) {
        // SAFETY: no arguments to get wrong.
        unsafe { self.context.Flush() };
    }
}

pub struct Timer {
    disjoint: ID3D11Query,
    start: ID3D11Query,
    end: ID3D11Query,
}

/// One dispatch with everything bound to it.
pub struct Pass {
    pub shader: ID3D11ComputeShader,
    pub inputs: Vec<Option<ID3D11ShaderResourceView>>,
    pub outputs: Vec<Option<ID3D11UnorderedAccessView>>,
    pub samplers: Vec<Option<ID3D11SamplerState>>,
    pub constants: Vec<Option<ID3D11Buffer>>,
    pub groups: (u32, u32),
}

fn bytes_of(blob: &ID3DBlob) -> Vec<u8> {
    // SAFETY: the blob owns that many bytes while it lives.
    unsafe { std::slice::from_raw_parts(blob.GetBufferPointer().cast::<u8>(), blob.GetBufferSize()).to_vec() }
}

/// How many places a shader's listing has for `[constant buffers, samplers, inputs, outputs]`: one more than the last it
/// uses, as a shader may leave out the ones before (three of LSFG 4 use only the second sampler).
fn places(listing: &str) -> [usize; 4] {
    let mut layout = [0; 4];
    for line in listing.lines().map(str::trim) {
        for (kind, (declares, letters)) in [("dcl_constantbuffer", "cb"), ("dcl_sampler", "s"), ("dcl_resource", "t"), ("dcl_uav", "u")].iter().enumerate() {
            let Some(rest) = line.strip_prefix(declares) else { continue };
            let slot = rest.split([' ', ',', '[']).find_map(|word| word.to_ascii_lowercase().strip_prefix(letters)?.parse::<usize>().ok());
            if let Some(slot) = slot {
                layout[kind] = layout[kind].max(slot + 1);
            }
        }
    }
    layout
}

/// How many places a compiled shader has for its constant buffers, samplers, inputs and outputs.
pub fn layout_of(code: &[u8]) -> Result<[usize; 4]> {
    // SAFETY: the slice is the whole shader.
    let text = unsafe { D3DDisassemble(code.as_ptr().cast(), code.len(), 0, PCSTR::null()) }.map_err(fail("cannot read a shader"))?;
    Ok(places(&String::from_utf8_lossy(&bytes_of(&text))))
}

#[cfg(test)]
mod tests {
    use super::places;

    #[test]
    fn counts_the_places_before_the_only_one_a_shader_uses() {
        let listing = "cs_5_0\n  dcl_globalFlags refactoringAllowed\n  dcl_constantbuffer CB0[2], immediateIndexed\n  dcl_sampler s1, mode_default\n  \
                       dcl_resource_texture2d (float,float,float,float) t0\n  dcl_resource_texture2d (float,float,float,float) t1\n  \
                       dcl_uav_typed_texture2d (unorm,unorm,unorm,unorm) u0\n  dcl_temps 4\n";
        assert_eq!(places(listing), [1, 2, 2, 1]);
    }
}
