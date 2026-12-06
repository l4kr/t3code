export const applePhoneBridgeScript = String.raw`import asyncio
import base64
import contextlib
import hmac
import io
import json
import os
import secrets
import socket
import sys
import time

IDLE_SECONDS = 30
KEEPALIVE_SECONDS = 5
READY_SECONDS = 45
MJPEG_FPS = 15
MJPEG_WIDTH = 750

TAG_KEYFRAME = 2
TAG_DELTA = 3
TAG_HEVC_DESCRIPTION = 32
TAG_KEEPALIVE = 0

WS_TOUCH = 0x03
WS_BUTTON = 0x04
WS_KEY = 0x06
WS_ORIENTATION = 0x07
WS_SCREEN = 0x82
WS_ADMITTED = 0x83

ORIENTATIONS = ["portrait", "landscape_left", "portrait_upside_down", "landscape_right"]
ORIENTATION_BY_ROTATION = {
    0: "portrait",
    90: "landscape_left",
    180: "portrait_upside_down",
    -90: "landscape_right",
}
REPORTED_ORIENTATIONS = {
    "portrait": "portrait",
    "landscapeLeft": "landscape_left",
    "portraitUpsideDown": "portrait_upside_down",
    "landscapeRight": "landscape_right",
}


class BitReader:
    def __init__(self, data):
        self.bits = "".join(f"{byte:08b}" for byte in data)
        self.position = 0

    def read(self, count):
        value = self.bits[self.position : self.position + count]
        if len(value) != count:
            raise ValueError("truncated parameter set")
        self.position += count
        return value

    def ue(self):
        zeros = 0
        while self.read(1) == "0":
            zeros += 1
        return int("1" + self.read(zeros), 2) - 1


def ue_bits(value):
    binary = f"{value + 1:b}"
    return "0" * (len(binary) - 1) + binary


def unescape(data):
    return data.replace(b"\x00\x00\x03", b"\x00\x00")


def escape(data):
    out = bytearray()
    zeros = 0
    for byte in data:
        if zeros >= 2 and byte <= 3:
            out.append(3)
            zeros = 0
        out.append(byte)
        zeros = zeros + 1 if byte == 0 else 0
    return bytes(out)


def crop_sps(sps, width, height):
    reader = BitReader(unescape(sps[2:]))
    reader.read(4)
    sub_layers = int(reader.read(3), 2)
    reader.read(1 + 96)
    flags = [reader.read(2) for _ in range(sub_layers)]
    if sub_layers > 0:
        reader.read(2 * (8 - sub_layers))
    for flag in flags:
        reader.read((88 if flag[0] == "1" else 0) + (8 if flag[1] == "1" else 0))
    reader.ue()
    chroma = reader.ue()
    if chroma == 3:
        reader.read(1)
    coded_width = reader.ue()
    coded_height = reader.ue()
    window_start = reader.position
    if reader.read(1) == "1":
        for _ in range(4):
            reader.ue()
    right = (coded_width - width) // 2
    bottom = (coded_height - height) // 2
    if chroma != 1 or right < 0 or bottom < 0:
        return sps
    tail = reader.bits[reader.position :].rstrip("0")
    window = "1" + ue_bits(0) + ue_bits(right) + ue_bits(0) + ue_bits(bottom)
    bits = reader.bits[:window_start] + window + tail
    bits += "0" * (-len(bits) % 8)
    rbsp = bytes(int(bits[index : index + 8], 2) for index in range(0, len(bits), 8))
    return sps[:2] + escape(rbsp)


def parameter_sets(record):
    sets = {}
    position = 23
    for _ in range(record[22]):
        kind = record[position] & 0x3F
        count = int.from_bytes(record[position + 1 : position + 3], "big")
        position += 3
        for _ in range(count):
            size = int.from_bytes(record[position : position + 2], "big")
            position += 2
            sets[kind] = record[position : position + size]
            position += size
    return sets


def cropped_record(record, width, height):
    sets = parameter_sets(record)
    sets[33] = crop_sps(sets[33], width, height)
    out = bytearray(record[:22])
    out.append(3)
    for kind in (32, 33, 34):
        out.append(kind)
        out += (1).to_bytes(2, "big") + len(sets[kind]).to_bytes(2, "big") + sets[kind]
    return bytes(out), sets


def picture_nals(payload):
    position = 0
    while position + 4 <= len(payload):
        size = int.from_bytes(payload[position : position + 4], "big")
        nal = payload[position + 4 : position + 4 + size]
        position += 4 + size
        if nal and (nal[0] >> 1) & 0x3F not in (32, 33, 34):
            yield nal


def length_prefixed(payload):
    return b"".join(len(nal).to_bytes(4, "big") + nal for nal in picture_nals(payload))


def annexb(payload):
    return b"".join(b"\x00\x00\x00\x01" + nal for nal in picture_nals(payload))


def frame(tag, payload=b""):
    return (len(payload) + 1).to_bytes(4, "big") + bytes([tag]) + payload


class StreamUnavailable(Exception):
    pass


class Phone:
    def __init__(self, port, password):
        self.port = port
        self.headers = (
            f"Host: 127.0.0.1:{port}\r\nAuthorization: Basic "
            + base64.b64encode(f"t3:{password}".encode()).decode()
            + "\r\n"
        ).encode()
        self.display = None
        self.orientation = None
        self.sockets = set()
        self.clients = 0
        self.idle_since = time.monotonic()

    @contextlib.contextmanager
    def client(self):
        self.clients += 1
        try:
            yield
        finally:
            self.clients -= 1
            self.idle_since = time.monotonic()

    async def connect(self, method, path, body=b""):
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port, limit=16 * 1024 * 1024)
        try:
            writer.write(
                f"{method} {path} HTTP/1.1\r\n".encode()
                + self.headers
                + f"Content-Length: {len(body)}\r\n\r\n".encode()
                + body
            )
            await writer.drain()
            status, headers = await self.head(reader)
            return reader, writer, status, headers
        except BaseException:
            writer.close()
            raise

    async def head(self, reader):
        lines = (await reader.readuntil(b"\r\n\r\n")).decode("latin-1").split("\r\n")
        headers = dict(line.lower().split(": ", 1) for line in lines[1:] if ": " in line)
        return int(lines[0].split(" ")[1]), headers

    async def config(self):
        reader, writer, status, headers = await self.connect("GET", "/codec")
        try:
            length = headers.get("content-length")
            body = await (reader.readexactly(int(length)) if length else reader.read())
        finally:
            writer.close()
        if status != 200:
            raise StreamUnavailable(body.decode("utf-8", "replace"))
        return json.loads(body)

    def screen(self):
        rotation = self.display.get("rotation", 0)
        return {
            "width": self.display["width"],
            "height": self.display["height"],
            "orientation": ORIENTATION_BY_ROTATION.get(rotation, "portrait"),
        }

    async def show(self, display):
        if not display or display == self.display:
            return
        if self.display and display.get("rotation") != self.display.get("rotation"):
            self.orientation = None
        self.display = display
        message = bytes([WS_SCREEN]) + json.dumps(self.screen()).encode()
        for socket_ in list(self.sockets):
            with contextlib.suppress(Exception):
                await socket_.send_bytes(message)

    async def described(self, config):
        await self.show(config.get("display"))
        record = base64.b64decode(config["description"])
        if not self.display:
            return record, parameter_sets(record)
        return cropped_record(record, self.display["width"], self.display["height"])

    async def messages(self):
        reader, writer, status, _ = await self.connect("GET", "/stream.bin")
        try:
            if status != 200:
                raise StreamUnavailable("The device's video is not ready.")
            buffer = bytearray()
            while True:
                size = int((await reader.readuntil(b"\r\n")).strip(), 16)
                if size == 0:
                    return
                buffer += await reader.readexactly(size)
                await reader.readexactly(2)
                while len(buffer) >= 4:
                    length = int.from_bytes(buffer[:4], "big")
                    if len(buffer) < 4 + length:
                        break
                    message = bytes(buffer[4 : 4 + length])
                    del buffer[: 4 + length]
                    yield message[0], message[1:]
        except asyncio.IncompleteReadError:
            return
        finally:
            writer.close()

    async def video(self):
        record, _ = await self.described(await self.config())
        yield frame(TAG_HEVC_DESCRIPTION, record)
        async for kind, payload in self.messages():
            if kind in (0, 2):
                if kind == 2:
                    yield frame(TAG_HEVC_DESCRIPTION, record)
                yield frame(TAG_KEYFRAME, length_prefixed(payload))
            elif kind == 1:
                yield frame(TAG_DELTA, length_prefixed(payload))
            elif kind == 3:
                record, _ = await self.described(json.loads(payload))
                yield frame(TAG_HEVC_DESCRIPTION, record)
            elif kind == 4:
                await self.show({**self.display, "rotation": json.loads(payload)["rotation"]})

    async def images(self):
        from PIL import Image
        from pymobiledevice3.remote.core_device.vt_jpeg import HevcToBgraTranscoder

        loop = asyncio.get_running_loop()
        latest = asyncio.Queue(maxsize=1)
        transcoder = None

        def offer(item):
            if latest.full():
                latest.get_nowait()
            latest.put_nowait(item)

        def transcode(sets):
            made = HevcToBgraTranscoder(
                sets[32],
                sets[33],
                sets[34],
                on_frame=lambda pixels: loop.call_soon_threadsafe(
                    offer, (pixels, made.width, made.height)
                ),
            )
            return made

        def encode(pixels, width, height):
            image = Image.frombuffer("RGB", (width, height), pixels, "raw", "BGRX", 0, 1)
            if self.display:
                image = image.crop((0, 0, min(width, self.display["width"]), min(height, self.display["height"])))
            if image.width > MJPEG_WIDTH:
                image = image.resize(
                    (MJPEG_WIDTH, round(image.height * MJPEG_WIDTH / image.width)),
                    Image.BILINEAR,
                )
            out = io.BytesIO()
            image.save(out, "JPEG", quality=70)
            return out.getvalue()

        async def feed():
            nonlocal transcoder
            try:
                _, sets = await self.described(await self.config())
                transcoder = transcode(sets)
                async for kind, payload in self.messages():
                    if kind in (0, 1, 2):
                        transcoder.feed(annexb(payload))
                    elif kind == 3:
                        _, sets = await self.described(json.loads(payload))
                        transcoder.close()
                        transcoder = transcode(sets)
                    elif kind == 4:
                        await self.show({**self.display, "rotation": json.loads(payload)["rotation"]})
            finally:
                offer(None)

        feeding = asyncio.create_task(feed())
        try:
            while (item := await latest.get()) is not None:
                started = time.monotonic()
                yield await loop.run_in_executor(None, encode, *item)
                await asyncio.sleep(max(0, 1 / MJPEG_FPS - (time.monotonic() - started)))
        finally:
            feeding.cancel()
            with contextlib.suppress(BaseException):
                await feeding
            if transcoder is not None:
                await loop.run_in_executor(None, transcoder.close)


class Input:
    def __init__(self, phone, rsd):
        self.phone = phone
        self.rsd = rsd
        self.connection = None
        self.held = set()
        self.touching = None

    async def post(self, path, payload):
        body = json.dumps(payload).encode()
        if self.connection is None:
            self.connection = await asyncio.open_connection("127.0.0.1", self.phone.port)
        reader, writer = self.connection
        writer.write(
            f"POST {path} HTTP/1.1\r\n".encode()
            + self.phone.headers
            + f"Content-Length: {len(body)}\r\n\r\n".encode()
            + body
        )
        await writer.drain()
        _, headers = await self.phone.head(reader)
        await reader.readexactly(int(headers.get("content-length", "0")))

    async def touch(self, message):
        x = round(min(1, max(0, message["x"])) * 65535)
        y = round(min(1, max(0, message["y"])) * 65535)
        ended = message["type"] == "end"
        self.touching = None if ended else (x, y)
        await self.post("/touch", {"type": "release" if ended else "contact", "x": x, "y": y})

    async def button(self, message):
        name = message["button"]
        if name in ("home", "lock"):
            await self.post("/button", {"name": name})
        elif name == "app_switcher":
            await self.post("/button", {"name": "home"})
            await asyncio.sleep(0.15)
            await self.post("/button", {"name": "home"})

    async def key(self, message):
        usage = int(message["usage"])
        if message["type"] == "down":
            self.held.add(usage)
        else:
            self.held.discard(usage)
        await self.post("/key", {"usages": sorted(self.held)})

    async def rotate(self, message):
        from pymobiledevice3.remote.core_device.orientation_service import OrientationService

        target = message["orientation"]
        current = self.phone.orientation or self.phone.screen()["orientation"]
        turns = (ORIENTATIONS.index(target) - ORIENTATIONS.index(current)) % 4
        direction, count = ("right", 1) if turns == 3 else ("left", turns)
        async with OrientationService(self.rsd) as service:
            for _ in range(count):
                reply = await service.rotate(direction)
                self.phone.orientation = REPORTED_ORIENTATIONS.get(
                    reply.get("currentDeviceOrientation"), self.phone.orientation
                )

    async def receive(self, data):
        message = json.loads(data[1:])
        if data[0] == WS_TOUCH:
            await self.touch(message)
        elif data[0] == WS_BUTTON:
            await self.button(message)
        elif data[0] == WS_KEY:
            await self.key(message)
        elif data[0] == WS_ORIENTATION:
            await self.rotate(message)

    async def close(self):
        with contextlib.suppress(Exception):
            if self.touching is not None:
                await self.post("/touch", {"type": "release", "x": self.touching[0], "y": self.touching[1]})
            if self.held:
                await self.post("/key", {"usages": []})
        if self.connection is not None:
            self.connection[1].close()


def application(phone, rsd, token):
    from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
    from fastapi.responses import JSONResponse, StreamingResponse

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    expected = f"Bearer {token}"

    def allowed(headers):
        return hmac.compare_digest(headers.get("authorization", ""), expected)

    @app.middleware("http")
    async def authorize(request: Request, call_next):
        if not allowed(request.headers):
            return JSONResponse({"error": "unauthorized"}, 401)
        return await call_next(request)

    @app.get("/config")
    async def config():
        return phone.screen()

    @app.get("/health")
    async def health():
        return {"ok": True}

    async def kept_alive(source, idle):
        iterator = source.__aiter__()
        pending = asyncio.ensure_future(iterator.__anext__())
        try:
            with phone.client():
                while True:
                    done, _ = await asyncio.wait({pending}, timeout=KEEPALIVE_SECONDS)
                    if not done:
                        if idle is not None:
                            yield idle
                        continue
                    try:
                        item = pending.result()
                    except (StopAsyncIteration, StreamUnavailable):
                        return
                    yield item
                    pending = asyncio.ensure_future(iterator.__anext__())
        finally:
            pending.cancel()
            with contextlib.suppress(BaseException):
                await pending
            with contextlib.suppress(BaseException):
                await iterator.aclose()

    @app.get("/stream.avcc")
    async def avcc():
        return StreamingResponse(
            kept_alive(phone.video(), frame(TAG_KEEPALIVE)), media_type="application/octet-stream"
        )

    @app.get("/stream.mjpeg")
    async def mjpeg():
        async def parts():
            async for image in kept_alive(phone.images(), None):
                yield (
                    f"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {len(image)}\r\n\r\n".encode()
                    + image
                    + b"\r\n"
                )

        return StreamingResponse(parts(), media_type="multipart/x-mixed-replace; boundary=frame")

    @app.websocket("/ws")
    async def control(websocket: WebSocket):
        if not allowed(websocket.headers):
            await websocket.close(1008)
            return
        await websocket.accept()
        commands = Input(phone, rsd)
        with phone.client():
            try:
                phone.sockets.add(websocket)
                await websocket.send_bytes(bytes([WS_SCREEN]) + json.dumps(phone.screen()).encode())
                await websocket.send_bytes(bytes([WS_ADMITTED]))
                while True:
                    data = await websocket.receive_bytes()
                    try:
                        await commands.receive(data)
                    except (ValueError, KeyError, IndexError):
                        continue
            except WebSocketDisconnect:
                pass
            finally:
                phone.sockets.discard(websocket)
                await commands.close()

    return app


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def report(message):
    print(json.dumps(message), flush=True)


async def parent_gone():
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    request = json.loads(await reader.readline())
    return request, asyncio.create_task(reader.read())


async def idle(phone):
    while phone.clients > 0 or time.monotonic() - phone.idle_since < IDLE_SECONDS:
        await asyncio.sleep(1)


async def started(phone, serving):
    deadline = time.monotonic() + READY_SECONDS
    while True:
        if serving.done():
            serving.result()
            raise StreamUnavailable("The device's screen stream stopped.")
        try:
            await phone.show((await phone.config()).get("display"))
            if phone.display:
                return
        except (OSError, StreamUnavailable, asyncio.IncompleteReadError):
            pass
        if time.monotonic() > deadline:
            raise StreamUnavailable("The device did not start its screen stream. Unlock it and try again.")
        await asyncio.sleep(0.2)


async def main():
    import uvicorn
    from pymobiledevice3.remote.core_device.screen_stream import ScreenStreamServer
    from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel

    request, detached = await parent_gone()
    password = secrets.token_urlsafe(24)
    port = free_port()
    phone = Phone(port, password)
    async with UserspaceRsdTunnel(serial=request["udid"]) as rsd:
        stream = ScreenStreamServer(
            rsd, http_port=port, password=password, audio_default_on=False, compensate=False
        )
        serving = asyncio.create_task(stream.serve())
        try:
            await started(phone, serving)
            server = uvicorn.Server(
                uvicorn.Config(
                    application(phone, rsd, request["token"]),
                    host="127.0.0.1",
                    port=request["port"],
                    log_level="warning",
                    ws="wsproto",
                    lifespan="off",
                    timeout_graceful_shutdown=1,
                )
            )
            server.install_signal_handlers = lambda: None
            listening = asyncio.create_task(server._serve())
            while not server.started:
                if listening.done():
                    listening.result()
                    raise OSError("The bridge could not listen.")
                await asyncio.sleep(0.05)
            report({"ready": True})
            await asyncio.wait(
                {serving, listening, detached, asyncio.create_task(idle(phone))},
                return_when=asyncio.FIRST_COMPLETED,
            )
            server.should_exit = True
            await listening
        finally:
            serving.cancel()
            with contextlib.suppress(BaseException):
                await asyncio.wait_for(serving, 5)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except BaseException as error:
        report({"error": str(error) or type(error).__name__})
        sys.stdout.flush()
        os._exit(1)
    os._exit(0)
`;
