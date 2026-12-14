"""Processes a whole video with RIFE or EMA-VFI on an NVIDIA card.

worker.py <flags> -- <ffmpeg> <decode arguments> --encode <encode arguments>

Like grabberx-smooth, it runs both ffmpegs itself: one hands it the source frames, the other writes what it makes.
`{size}` in the encode arguments becomes the frame size. It reports on stderr, one line each:
`stage <text>`, `progress <frames done> <frames in all>`, `error <text>`.
"""

import argparse
import importlib
import json
import math
import os
import queue
import subprocess
import sys
import threading
import time
import traceback
import types
from functools import partial

os.environ.setdefault("CUDA_MODULE_LOADING", "LAZY")

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

REPORT_SECONDS = 0.5
NO_WINDOW = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}


def say(*words):
    print(*words, file=sys.stderr, flush=True)


class Colour:
    """8-bit 4:2:0 limited range and RGB, on the card. Chroma sits left of centre, as H.264 video has it."""

    def __init__(self, matrix, width, height, device):
        self.w, self.h = width, height
        self.cw, self.ch = width // 2, height // 2
        kr, kb = (0.2126, 0.0722) if matrix == "bt709" else (0.299, 0.114)
        self.kr, self.kg, self.kb = kr, 1.0 - kr - kb, kb
        kernel = torch.tensor([[0.125, 0.25, 0.125], [0.125, 0.25, 0.125]], device=device)
        self.kernel = kernel.view(1, 1, 2, 3).repeat(2, 1, 1, 1)

    def luma(self, frame):
        return frame[: self.w * self.h]

    def rgb(self, frame):
        size = self.w * self.h
        half = self.cw * self.ch
        y = frame[:size].view(1, 1, self.h, self.w).float()
        chroma = frame[size : size + 2 * half].view(1, 2, self.ch, self.cw).float()
        tall = F.interpolate(chroma, size=(self.h, self.cw), mode="bilinear", align_corners=False)
        after = torch.cat((tall[..., 1:], tall[..., -1:]), 3)
        full = torch.stack((tall, (tall + after) / 2), 4).flatten(3)
        y = (y - 16.0) / 219.0
        cb = (full[:, 0:1] - 128.0) / 224.0
        cr = (full[:, 1:2] - 128.0) / 224.0
        r = y + 2 * (1 - self.kr) * cr
        b = y + 2 * (1 - self.kb) * cb
        g = y - (2 * self.kb * (1 - self.kb) / self.kg) * cb - (2 * self.kr * (1 - self.kr) / self.kg) * cr
        return torch.cat((r, g, b), 1).clamp_(0.0, 1.0)

    def frame(self, rgb):
        rgb = rgb.float().clamp(0.0, 1.0)
        r, g, b = rgb[:, 0:1], rgb[:, 1:2], rgb[:, 2:3]
        y = self.kr * r + self.kg * g + self.kb * b
        chroma = torch.cat(((b - y) / (2 * (1 - self.kb)), (r - y) / (2 * (1 - self.kr))), 1)
        chroma = F.conv2d(F.pad(chroma, (1, 1, 0, 0), mode="replicate"), self.kernel, stride=2, groups=2)
        y = y * 219.0 + 16.0
        chroma = chroma * 224.0 + 128.0
        planes = torch.cat((y.flatten(), chroma.flatten()))
        return planes.add_(0.5).clamp_(0.0, 255.0).to(torch.uint8)


def engine_path(args, name, width, height):
    import tensorrt

    card = "".join(c if c.isalnum() else "-" for c in torch.cuda.get_device_name(0))
    return os.path.join(args.engines, f"{name}-{width}x{height}-fp16-{card}-trt{tensorrt.__version__}.pt2")


def compiled(path, module, inputs):
    """`module` as a TensorRT engine for exactly these shapes, built once and kept."""
    import torch_tensorrt

    if not os.path.isfile(path):
        say("stage Building the TensorRT engine. This happens once for a video size.")
        program = torch.export.export(module, inputs)
        built = torch_tensorrt.dynamo.compile(
            program,
            inputs=list(inputs),
            min_block_size=1,
            use_explicit_typing=True,
            device=torch.device("cuda", 0),
            # A laptop card has no room for both the network and the engine being built from it.
            offload_module_to_cpu=True,
        )
        os.makedirs(os.path.dirname(path), exist_ok=True)
        unfinished = f"{path[:-4]}.part.pt2"
        torch_tensorrt.save(built, unfinished, output_format="exported_program", arg_inputs=list(inputs))
        os.replace(unfinished, path)
    return torch_tensorrt.load(path).module()


class Rife:
    def __init__(self, args, width, height):
        sys.path.insert(0, args.code)
        module = importlib.import_module(f"vsrife.IFNet_HDv3_v{args.model.replace('.', '_')}")
        scale = 0.5 if args.half else 1.0
        modulo = 128 if args.model == "4.25.lite" else 64
        step = max(modulo, int(modulo / scale))
        self.w, self.h = width, height
        self.pw, self.ph = math.ceil(width / step) * step, math.ceil(height / step) * step

        state = torch.load(os.path.join(args.models, "rife", f"flownet_v{args.model}.pkl"), map_location="cpu", weights_only=True)
        state = {key.replace("module.", ""): value for key, value in state.items() if "module." in key}
        flownet = module.IFNet(scale, False)
        missing = flownet.load_state_dict(state, strict=False).missing_keys
        if missing:
            raise RuntimeError(f"the RIFE weights don't fit the network: {missing[:3]}")
        encode = module.Head()
        encode.load_state_dict({key[len("encode.") :]: value for key, value in state.items() if key.startswith("encode.")})
        self.flownet = flownet.eval().cuda().half()
        self.encode = encode.eval().cuda().half()

        self.flow_div = torch.tensor([(self.pw - 1.0) / 2.0, (self.ph - 1.0) / 2.0], device="cuda")
        across = torch.linspace(-1.0, 1.0, self.pw, device="cuda").view(1, 1, 1, self.pw).expand(-1, -1, self.ph, -1)
        down = torch.linspace(-1.0, 1.0, self.ph, device="cuda").view(1, 1, self.ph, 1).expand(-1, -1, -1, self.pw)
        self.grid = torch.cat((across, down), 1)

        if args.trt:
            name = f"rife-{args.model}-s{scale}"
            picture = torch.zeros((1, 3, self.ph, self.pw), dtype=torch.half, device="cuda")
            features = self.encode(picture)
            timestep = torch.zeros((1, 1, self.ph, self.pw), dtype=torch.half, device="cuda")
            inputs = (picture, picture.clone(), timestep, self.flow_div, self.grid, features, features.clone())
            self.encode = compiled(engine_path(args, f"{name}-encode", self.pw, self.ph), self.encode, (picture,))
            self.flownet = compiled(engine_path(args, f"{name}-flow", self.pw, self.ph), self.flownet, inputs)

    def prepare(self, rgb):
        picture = F.pad(rgb.half(), (0, self.pw - self.w, 0, self.ph - self.h))
        return picture, self.encode(picture)

    def between(self, first, second, timesteps):
        for t in timesteps:
            timestep = torch.full((1, 1, self.ph, self.pw), t, dtype=torch.half, device="cuda")
            out = self.flownet(first[0], second[0], timestep, self.flow_div, self.grid, first[1], second[1])
            yield out[:, :, : self.h, : self.w]


def timm_stand_in():
    """EMA-VFI takes three small helpers from timm, which would otherwise pull in half a gigabyte of other things."""

    class DropPath(nn.Identity):
        def __init__(self, drop_prob=0.0):
            super().__init__()

    layers = types.ModuleType("timm.models.layers")
    layers.DropPath = DropPath
    layers.to_2tuple = lambda value: tuple(value) if isinstance(value, (tuple, list)) else (value, value)
    layers.trunc_normal_ = nn.init.trunc_normal_
    models = types.ModuleType("timm.models")
    models.layers = layers
    timm = types.ModuleType("timm")
    timm.models = models
    sys.modules.update({"timm": timm, "timm.models": models, "timm.models.layers": layers})


def ema_network(args):
    timm_stand_in()
    sys.path.insert(0, os.path.join(args.code, "ema"))
    from model import feature_extractor, flow_estimation
    from safetensors.torch import load_file

    width, depth, name = (32, [2, 2, 2, 4, 4], "ours_t") if args.model == "full" else (16, [2, 2, 2, 2, 2], "ours_small_t")
    shared = {
        "embed_dims": [width * 2**i for i in range(5)],
        "motion_dims": [0, 0, 0, 8 * width // depth[-2], 16 * width // depth[-1]],
        "depths": depth,
        "num_heads": [8 * width // 32, 16 * width // 32],
        "window_sizes": [7, 7],
    }
    backbone = feature_extractor.feature_extractor(**shared, mlp_ratios=[4, 4], qkv_bias=True, norm_layer=partial(nn.LayerNorm, eps=1e-6))
    network = flow_estimation.MultiScaleFlow(backbone, **shared, scales=[4, 8, 16], hidden_dims=[4 * width, 4 * width], c=width)
    network.load_state_dict(load_file(os.path.join(args.models, "ema", f"{name}.safetensors")), strict=True)
    return network.eval().cuda(), feature_extractor, sys.modules["model.warplayer"].warp


class EmaFeatures(nn.Module):
    def __init__(self, network):
        super().__init__()
        self.network = network

    def forward(self, first, second):
        appearance, motion = self.network.feature_bone(first, second)
        return (*appearance, motion[3], motion[4])


class EmaRender(nn.Module):
    """`calculate_flow` and `coraseWarp_and_Refine`, with the time between the frames as an input."""

    def __init__(self, network, warp):
        super().__init__()
        self.network = network
        self.warp = warp

    def forward(self, first, second, t, a0, a1, a2, a3, a4, m3, m4):
        appearance = [a0, a1, a2, a3, a4]
        motion = [None, None, None, m3, m4]
        images = torch.cat((first, second), 1)
        pairs = first.shape[0]
        flow, mask = None, None
        for i in range(self.network.flow_num_stage):
            features = torch.cat(
                [t * motion[-1 - i][:pairs], (1 - t) * motion[-1 - i][pairs:], appearance[-1 - i][:pairs], appearance[-1 - i][pairs:]], 1
            )
            if flow is None:
                flow, mask = self.network.block[i](features, images, None)
            else:
                warped = (self.warp(first, flow[:, :2]), self.warp(second, flow[:, 2:4]))
                step, more = self.network.block[i](features, torch.cat((images, *warped, mask), 1), flow)
                flow, mask = flow + step, mask + more
        return self.network.coraseWarp_and_Refine(images, appearance, flow, mask)


def padded_size(width, height):
    return math.ceil(width / 32) * 32, math.ceil(height / 32) * 32


def ema_engines(args, width, height):
    return [engine_path(args, f"ema-{args.model}-{part}", *padded_size(width, height)) for part in ("features", "render")]


def build_ema(args, width, height):
    """Builds EMA-VFI's two engines. The network is patched to make them, so nothing else may run in this process."""
    pw, ph = padded_size(width, height)
    features_path, render_path = ema_engines(args, width, height)
    network, extractor, warp = ema_network(args)

    def half_warp(picture, flow):
        return warp(picture.float(), flow.float()).to(picture.dtype)

    features_of = EmaFeatures(network).eval()
    render = EmaRender(network, warp).eval()
    picture = torch.zeros((1, 3, ph, pw), device="cuda")
    timestep = torch.full((1, 1, 1, 1), 0.5, device="cuda")
    render(picture, picture, timestep, *features_of(picture, picture))
    # The window masks are registered as buffers on the first pass, which an exported graph can't do.
    for block in network.modules():
        if isinstance(block, extractor.MotionFormerBlock) and "attn_mask" in block._buffers:
            mask = block._buffers.pop("attn_mask")
            size = int(block._buffers.pop("HW").item())
            block.attn_mask = mask.to("cuda").half()
            block.HW = types.SimpleNamespace(item=lambda size=size: size)
    network.half()

    # The mask for the padded edge is made in full precision, which would pull the attention up with it.
    def pad_in_kind(x, size, window_size, pad=extractor.pad_if_needed):
        padded, mask = pad(x, size, window_size)
        return padded, None if mask is None else mask.to(x.device, x.dtype)

    extractor.pad_if_needed = pad_in_kind
    bone = network.feature_bone
    bone.cor.clear()
    bone.get_cor = lambda shape, device, plain=bone.get_cor: plain(shape, device).half()
    sys.modules["model.flow_estimation"].warp = half_warp
    sys.modules["model.warplayer"].backwarp_tenGrid.clear()
    render.warp = half_warp

    picture, timestep = picture.half(), timestep.half()
    features = tuple(features_of(picture, picture))
    compiled(features_path, features_of, (picture, picture.clone()))
    # Building moved the network off the card to make room.
    network.cuda()
    compiled(render_path, render, (picture, picture.clone(), timestep, *features))


def built_apart(args, width, height):
    """
    Runs `build_ema` in a process of its own, which gives all its graphics memory back, and whose failure leaves this
    one able to carry on in PyTorch.
    """
    command = [sys.executable, "-I", os.path.abspath(__file__), "--build", "--model", args.model, "--code", args.code]
    command += ["--models", args.models, "--engines", args.engines, "--size", f"{width}x{height}"]
    return subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, **NO_WINDOW).returncode == 0


class Ema:
    def __init__(self, args, width, height):
        self.w, self.h = width, height
        self.pw, self.ph = padded_size(width, height)
        self.pad = ((self.pw - width) // 2, self.pw - width - (self.pw - width) // 2, (self.ph - height) // 2, self.ph - height - (self.ph - height) // 2)
        self.twice = args.twice
        engines = ema_engines(args, width, height) if args.trt else []
        trt = args.trt and (all(map(os.path.isfile, engines)) or built_apart(args, width, height))
        if trt:
            import torch_tensorrt

            self.features, self.render = (torch_tensorrt.load(path).module() for path in engines)
        else:
            if args.trt:
                say("stage TensorRT couldn't build this model, so PyTorch runs it.")
            network, _, warp = ema_network(args)
            self.features = EmaFeatures(network).eval()
            self.render = EmaRender(network, warp).eval()
        # PyTorch mixes the precisions itself; TensorRT needs the whole network in half.
        self.precision = torch.half if trt else torch.float

    def prepare(self, rgb):
        return F.pad(rgb.to(self.precision), self.pad, mode="replicate")

    def run(self, first, second, timesteps):
        with torch.autocast("cuda", torch.float16, enabled=self.precision == torch.float):
            features = self.features(first, second)
            for t in timesteps:
                timestep = torch.full((1, 1, 1, 1), t, dtype=self.precision, device="cuda")
                yield self.render(first, second, timestep, *features).clone()

    def between(self, first, second, timesteps):
        left, top = self.pad[0], self.pad[2]
        crop = lambda picture: picture[:, :, top : top + self.h, left : left + self.w]
        if not self.twice:
            for out in self.run(first, second, timesteps):
                yield crop(out)
            return
        turned = list(self.run(first.flip(2, 3), second.flip(2, 3), timesteps))
        for out, other in zip(self.run(first, second, timesteps), turned):
            yield crop((out.float() + other.float().flip(2, 3)) / 2)


def read_frames(stream, size, frames):
    while True:
        frame = bytearray(size)
        view = memoryview(frame)
        got = 0
        while got < size:
            count = stream.readinto(view[got:])
            if not count:
                frames.put(None)
                return
            got += count
        frames.put(frame)


class Staging:
    """
    Frames on their way from the card, in page-locked memory: the card copies one out while it draws the next, instead of
    standing still until each has arrived.
    """

    def __init__(self, size, count):
        self.buffers = [torch.empty(size, dtype=torch.uint8, pin_memory=True) for _ in range(count)]
        self.events = [torch.cuda.Event() for _ in range(count)]
        self.free = queue.Queue()
        for slot in range(count):
            self.free.put(slot)

    def send(self, frame, outgoing):
        slot = self.free.get()
        self.buffers[slot].copy_(frame, non_blocking=True)
        self.events[slot].record()
        outgoing.put(slot)

    def arrived(self, slot):
        self.events[slot].synchronize()
        return self.buffers[slot].numpy()


def write_frames(stream, frames, staging, failed):
    while True:
        frame = frames.get()
        if frame is None:
            break
        # A number is a frame still coming from the card; anything else is a source frame as it was read.
        slot = frame if isinstance(frame, int) else None
        if not failed.is_set():
            try:
                stream.write(frame if slot is None else staging.arrived(slot))
            except Exception:
                # Anything that ended this thread would leave the other waiting for ever for a slot.
                traceback.print_exc()
                failed.set()
        if slot is not None:
            staging.free.put(slot)
    try:
        stream.close()
    except OSError:
        failed.set()


def is_cut(first, second, threshold):
    """
    Whether two luma planes belong to different shots. How much the pixels changed isn't enough alone: a fast pan
    changes them all, and a cut between two dark shots hardly any. How the spread of brightness moved tells them apart.
    """
    change = (second.float() - first.float()).abs().mean().item() / 255.0
    if change > threshold * 2:
        return True
    spread = [torch.bincount((plane[::7] >> 4).long(), minlength=16).float() for plane in (first, second)]
    moved = ((spread[0] - spread[1]).abs().sum() / (2 * spread[0].sum())).item()
    return (change > threshold and moved > 0.05) or (change > threshold / 3 and moved > 0.4)


def process(args, ffmpeg, decode, encode):
    width, height = args.size
    if width % 2 or height % 2:
        raise RuntimeError("frames must have even sides")
    torch.backends.cudnn.benchmark = True
    say("stage Loading the model")
    colour = Colour(args.matrix, width, height, "cuda")
    engine = Rife(args, width, height) if args.engine == "rife" else Ema(args, width, height)

    decoder = subprocess.Popen([ffmpeg, *decode], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, bufsize=0, **NO_WINDOW)
    sized = [f"{width}x{height}" if a == "{size}" else a for a in encode]
    encoder = subprocess.Popen([ffmpeg, *sized], stdin=subprocess.PIPE, bufsize=0, **NO_WINDOW)
    try:
        draw(args, colour, engine, decoder.stdout, encoder)
    finally:
        # Left running, the encoder would go on writing a cut-short file after the failure was reported.
        for child in (encoder, decoder):
            child.kill()
            child.wait()


def draw(args, colour, engine, source, encoder):
    size = args.size[0] * args.size[1] * 3 // 2
    incoming, outgoing, broken = queue.Queue(6), queue.Queue(12), threading.Event()
    staging = Staging(size, 8)
    reader = threading.Thread(target=read_frames, args=(source, size, incoming), daemon=True)
    writer = threading.Thread(target=write_frames, args=(encoder.stdin, outgoing, staging, broken), daemon=True)
    reader.start()
    writer.start()

    # Output frame n shows the source at n * step / whole, counted in source frames.
    step = args.fps[0] * args.out_fps[1]
    whole = args.fps[1] * args.out_fps[0]
    total = max(1, round(args.frames * whole / step))
    say(f"stage Making {args.out_fps[0] / args.out_fps[1]:g} fps")

    def upload(frame):
        return torch.frombuffer(frame, dtype=torch.uint8).to("cuda", non_blocking=True)

    first = incoming.get()
    if first is None:
        raise RuntimeError("the video has no frames to read")
    first_gpu = upload(first)
    first_ready = None
    n, index, reported = 0, 0, 0.0
    while first is not None:
        second = incoming.get()
        second_gpu = None if second is None else upload(second)
        times = []
        while n * step < (index + 1) * whole:
            times.append((n * step - index * whole) / whole)
            n += 1
        blend = [t for t in times if t > 1e-4]
        cut = second is None
        if not cut and blend and args.cut > 0:
            cut = is_cut(colour.luma(first_gpu), colour.luma(second_gpu), args.cut)
        second_ready = None
        made = iter(())
        if blend and not cut:
            if first_ready is None:
                first_ready = engine.prepare(colour.rgb(first_gpu))
            second_ready = engine.prepare(colour.rgb(second_gpu))
            made = engine.between(first_ready, second_ready, blend)
        for t in times:
            if broken.is_set():
                raise RuntimeError("the video couldn't be written")
            if t <= 1e-4 or cut:
                outgoing.put(first)
            else:
                staging.send(colour.frame(next(made)), outgoing)
            now = time.monotonic()
            if now - reported >= REPORT_SECONDS:
                reported = now
                say("progress", min(n, total), total)
        first, first_gpu, first_ready = second, second_gpu, second_ready
        index += 1

    outgoing.put(None)
    writer.join()
    if encoder.wait() != 0 or broken.is_set():
        raise RuntimeError("the video couldn't be written")
    say("progress", total, total)


def pair(text):
    first, second = text.replace("x", "/").split("/")
    return int(first), int(second)


def engine_parser():
    parser = argparse.ArgumentParser()
    for name in ("--model", "--code", "--models", "--engines"):
        parser.add_argument(name, required=True)
    parser.add_argument("--size", type=pair, required=True)
    return parser


def main():
    argv = sys.argv[1:]
    if argv == ["--check"]:
        import tensorrt
        import torch_tensorrt

        if not torch.cuda.is_available():
            print(json.dumps({"cuda": False}))
            return
        print(
            json.dumps(
                {
                    "cuda": True,
                    "gpu": torch.cuda.get_device_name(0),
                    "memory": torch.cuda.get_device_properties(0).total_memory,
                    "torch": torch.__version__,
                    "tensorrt": tensorrt.__version__,
                    "torchTensorrt": torch_tensorrt.__version__,
                }
            )
        )
        return
    if argv[:1] == ["--build"]:
        args = engine_parser().parse_args(argv[1:])
        say("stage Building the TensorRT engine. This happens once for a video size.")
        # Caught here so the process that asked for this, which carries on without it, isn't told it failed.
        try:
            with torch.inference_mode():
                build_ema(args, *args.size)
        except Exception:
            traceback.print_exc()
            sys.stderr.flush()
            os._exit(1)
        return

    split = argv.index("--")
    ffmpeg, rest = argv[split + 1], argv[split + 2 :]
    encode_at = rest.index("--encode")
    parser = engine_parser()
    parser.add_argument("--engine", choices=["rife", "ema"], required=True)
    parser.add_argument("--fps", type=pair, required=True)
    parser.add_argument("--out-fps", type=pair, required=True)
    parser.add_argument("--frames", type=int, required=True)
    parser.add_argument("--matrix", choices=["bt709", "smpte170m"], default="bt709")
    parser.add_argument("--cut", type=float, default=0.15)
    parser.add_argument("--half", action="store_true")
    parser.add_argument("--twice", action="store_true")
    parser.add_argument("--trt", action="store_true")
    args = parser.parse_args(argv[:split])

    if not torch.cuda.is_available():
        raise RuntimeError("no NVIDIA card was found")
    with torch.inference_mode():
        process(args, ffmpeg, rest[:encode_at], rest[encode_at + 1 :])


if __name__ == "__main__":
    try:
        main()
    except torch.cuda.OutOfMemoryError:
        say("error memory")
        sys.stderr.flush()
        os._exit(1)
    except Exception as error:
        traceback.print_exc()
        say("error", str(error).splitlines()[0] if str(error) else type(error).__name__)
        sys.stderr.flush()
        os._exit(1)
    # The card's libraries can hang while Python takes itself apart.
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)
