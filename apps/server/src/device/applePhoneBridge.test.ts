import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { applePhoneBridgeScript } from "./applePhoneBridge.ts";

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const bridgeFunctions = applePhoneBridgeScript.replace(
  'if __name__ == "__main__":',
  "if __name__ == 'bridge':",
);

const evaluate = Effect.fn("evaluate")(function* (expression: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = (command: string) =>
    spawner.string(
      ChildProcess.make(
        command,
        ["-c", `import json, sys\nexec(sys.stdin.read())\nprint("T3" + json.dumps(${expression}))`],
        { stdin: { stream: Stream.make(new TextEncoder().encode(bridgeFunctions)) } },
      ),
    );
  for (const command of ["python3", "python"]) {
    const output = yield* run(command).pipe(Effect.orElseSucceed(() => ""));
    const result = /^T3(.+)$/m.exec(output)?.[1];
    if (result !== undefined) return decodeJson(result);
  }
  return yield* Effect.die("Python could not evaluate the bridge");
}, Effect.provide(NodeServices.layer));

const RECORD = `base64.b64decode("AQFgAAAAsAAAAAAAlvAA/P34+AAACwMgAAEAGEABHAH//wFgAAADALAAAAMAAAMAlgzAkCEAAQA/QgERAWAAAAMAsAAAAwAAAwCWSACOIAJoWIDO5FIYufxPwv6G/UP+qCP1UE/qqCv1VQX+qqgz9VVSm4EBAQBAIgABAAhEAUgHLwWyQA==")`;

describe("the iPhone bridge", () => {
  it.live("crops the encoder's padding so the picture is exactly the phone's screen", () =>
    Effect.gen(function* () {
      const window = (width: number, height: number) =>
        evaluate(
          `(lambda r: [r.read(104), r.ue(), r.ue(), r.ue(), r.ue(), r.read(1), r.ue(), r.ue(), r.ue(), r.ue()][3:])(BitReader(unescape(cropped_record(${RECORD}, ${width}, ${height})[1][33][2:])))`,
        );
      expect(yield* window(1125, 2436)).toEqual([1136, 2464, "1", 0, 5, 0, 14]);
      expect(yield* window(1136, 2464)).toEqual([1136, 2464, "1", 0, 0, 0, 0]);
    }),
  );

  it.live("keeps the rest of the stream's parameters", () =>
    Effect.gen(function* () {
      expect(
        yield* evaluate(
          `(lambda a, b: [a[32] == b[32], a[34] == b[34], *(BitReader(unescape(sets[33])).bits.rstrip("0")[-60:] for sets in (a, b))])(parameter_sets(${RECORD}), cropped_record(${RECORD}, 1125, 2436)[1])`,
        ),
      ).toSatisfy((result) => {
        const [vps, pps, before, after] = result as [boolean, boolean, string, string];
        return vps && pps && before === after;
      });
    }),
  );

  it.live("drops parameter sets repeated in the video, which would bring the padding back", () =>
    Effect.gen(function* () {
      expect(
        yield* evaluate(
          `length_prefixed(b"".join(len(nal).to_bytes(4, "big") + nal for nal in (bytes([64, 1, 9]), bytes([66, 1, 9]), bytes([68, 1, 9]), bytes([38, 1, 7])))).hex()`,
        ),
      ).toBe("00000003260107");
    }),
  );

  it.live("rotates from where the phone shows it after someone turns it by hand", () =>
    Effect.gen(function* () {
      expect(
        yield* evaluate(
          `(lambda phone: [setattr(phone, "display", {"width": 1, "height": 2, "rotation": 0}), setattr(phone, "orientation", "landscape_left"), asyncio.run(phone.show({"width": 1, "height": 2, "rotation": 180})), phone.orientation or phone.screen()["orientation"]][-1])(Phone(1, "x"))`,
        ),
      ).toBe("portrait_upside_down");
    }),
  );

  it.live("escapes bytes that would read as a start code", () =>
    Effect.gen(function* () {
      expect(yield* evaluate("escape(bytes([0, 0, 1, 0, 0, 0, 0, 3])).hex()")).toBe(
        "0000030100000300000303",
      );
      expect(yield* evaluate("unescape(escape(bytes([0, 0, 1, 0, 0, 0, 0, 3]))).hex()")).toBe(
        "0000010000000003",
      );
    }),
  );
});
