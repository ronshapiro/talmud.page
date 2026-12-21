import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {AgentError, getAgentRunner} from "./agent_runner";
import {
  asT3CliError,
  buildT3ThreadArgs,
  buildT3ThreadShowArgs,
  deriveT3ThreadTitle,
  parseT3ModelSpec,
  parseT3ThreadResponse,
  runT3,
  setT3CommandExecutorForTesting,
  T3CommandExecutor,
} from "./t3_runner";

describe("t3_runner", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {...originalEnv};
    delete process.env.T3_CLI_PATH;
    delete process.env.T3_PROJECT;
    delete process.env.T3_BASE_DIR;
    delete process.env.T3_PROVIDER;
    delete process.env.T3_MODEL_OPTIONS;
  });

  afterEach(() => {
    setT3CommandExecutorForTesting(undefined);
    process.env = originalEnv;
  });

  test("getAgentRunner returns runT3 for backend t3", () => {
    expect(getAgentRunner("t3")).toBe(runT3);
  });

  describe("parseT3ModelSpec", () => {
    test("returns empty spec when model is omitted or default", () => {
      expect(parseT3ModelSpec(undefined, undefined, undefined)).toEqual({
        provider: undefined,
        model: undefined,
        options: [],
      });
      expect(parseT3ModelSpec("default", "claudeAgent", "effort=high")).toEqual({
        provider: undefined,
        model: undefined,
        options: [],
      });
    });

    test("parses provider/model with inline query options and env defaults", () => {
      expect(
        parseT3ModelSpec(
          "claudeAgent/claude-sonnet-5-5?effort=high&fastMode=true",
          undefined,
          "effort=low,ultracode=true",
        ),
      ).toEqual({
        provider: "claudeAgent",
        model: "claude-sonnet-5-5",
        options: ["effort=high", "ultracode=true", "fastMode=true"],
      });
    });

    test("uses T3_PROVIDER when model has no slash", () => {
      expect(
        parseT3ModelSpec("gemini-helium", "antigravity_acct", "thought_level=medium"),
      ).toEqual({
        provider: "antigravity_acct",
        model: "gemini-helium",
        options: ["thought_level=medium"],
      });
    });

    test("throws descriptive AgentError when bare model has no provider", () => {
      expect(() => parseT3ModelSpec("claude-sonnet-5-5", undefined, undefined)).toThrow(
        AgentError,
      );
      expect(() => parseT3ModelSpec("claude-sonnet-5-5", undefined, undefined)).toThrow(
        /provider instance id and model/i,
      );
    });

    test("throws AgentError on malformed provider/model or option", () => {
      expect(() => parseT3ModelSpec("claudeAgent/", undefined, undefined)).toThrow(AgentError);
      expect(() => parseT3ModelSpec("/claude-sonnet-5-5", undefined, undefined)).toThrow(AgentError);
      expect(() => parseT3ModelSpec("claudeAgent/claude-sonnet-5-5?badoption", undefined, undefined))
        .toThrow(/Invalid T3 model option/);
    });
  });

  describe("deriveT3ThreadTitle", () => {
    test("extracts Rashi/Tosafot ref when present", () => {
      expect(deriveT3ThreadTitle("Translate Rashi on Zevachim 2a:1:1 carefully"))
        .toBe("RSI: Rashi on Zevachim 2a:1:1");
      expect(deriveT3ThreadTitle("Critique Tosafot on Berakhot 5b:2"))
        .toBe("RSI: Tosafot on Berakhot 5b:2");
    });

    test("falls back to truncated first non-empty line", () => {
      const longLine = "A".repeat(120);
      const title = deriveT3ThreadTitle(`\n\n${longLine}\nsecond`);
      expect(title.startsWith("RSI: ")).toBe(true);
      expect(title.length).toBeLessThanOrEqual(80);
      expect(title.endsWith("...")).toBe(true);
    });
  });

  describe("buildT3ThreadArgs", () => {
    test("builds thread start args with default model", () => {
      expect(buildT3ThreadArgs({
        project: "/repo",
        title: "RSI: Rashi on Zevachim 2a:1:1",
        modelSpec: {options: []},
      })).toEqual([
        "thread",
        "start",
        "--title",
        "RSI: Rashi on Zevachim 2a:1:1",
        "--wait",
        "--json",
        "/repo",
        "-",
      ]);
    });

    test("builds thread start args with provider, model, options, baseDir, and outputSchema", () => {
      expect(buildT3ThreadArgs({
        project: "/repo",
        baseDir: "/tmp/t3-home",
        title: "RSI task",
        modelSpec: {
          provider: "claudeAgent",
          model: "claude-sonnet-5-5",
          options: ["effort=high", "fastMode=true"],
        },
        outputSchemaPath: "/tmp/schema.json",
      })).toEqual([
        "thread",
        "start",
        "--base-dir",
        "/tmp/t3-home",
        "--title",
        "RSI task",
        "--provider",
        "claudeAgent",
        "--model",
        "claude-sonnet-5-5",
        "--option",
        "effort=high",
        "--option",
        "fastMode=true",
        "--output-schema",
        "/tmp/schema.json",
        "--wait",
        "--json",
        "/repo",
        "-",
      ]);
    });

    test("builds thread send args when resuming a session", () => {
      expect(buildT3ThreadArgs({
        project: "/repo",
        baseDir: "/tmp/t3-home",
        sessionId: "thread-123",
        resumeSession: true,
        outputSchemaPath: "/tmp/schema.json",
      })).toEqual([
        "thread",
        "send",
        "--base-dir",
        "/tmp/t3-home",
        "--output-schema",
        "/tmp/schema.json",
        "--wait",
        "--json",
        "thread-123",
        "-",
      ]);
    });

    test("builds thread show args", () => {
      expect(buildT3ThreadShowArgs("thread-123", "/tmp/t3-home", 5)).toEqual([
        "thread",
        "show",
        "--base-dir",
        "/tmp/t3-home",
        "--messages",
        "5",
        "--json",
        "thread-123",
      ]);
    });
  });

  describe("parseT3ThreadResponse", () => {
    test("prefers output field and serializes objects", () => {
      expect(parseT3ThreadResponse(JSON.stringify({
        threadId: "t-1",
        output: {valid: true},
        model: "gemini-helium",
      }))).toEqual({
        threadId: "t-1",
        text: JSON.stringify({valid: true}),
        model: "gemini-helium",
        toolUses: [],
        costUsd: undefined,
        durationSeconds: undefined,
        totalTokens: undefined,
        error: undefined,
      });
    });

    test("parses reply, messages, nested thread metadata, and errors", () => {
      expect(parseT3ThreadResponse(JSON.stringify({
        thread: {threadId: "t-2", model: "claude-sonnet-5-5"},
        messages: [
          {role: "user", text: "prompt"},
          {role: "assistant", text: "{\"valid\":false,\"reason\":\"typo\"}"},
        ],
        error: null, // eslint-disable-line unicorn/no-null
      }))).toMatchObject({
        threadId: "t-2",
        model: "claude-sonnet-5-5",
        text: "{\"valid\":false,\"reason\":\"typo\"}",
        error: undefined,
      });

      expect(parseT3ThreadResponse(JSON.stringify({
        threadId: "t-3",
        reply: "ok",
      }))?.text).toBe("ok");

      expect(parseT3ThreadResponse(JSON.stringify({
        threadId: "t-4",
        error: {message: "quota exceeded"},
      }))?.error).toBe("quota exceeded");
    });

    test("returns undefined for non-JSON output", () => {
      expect(parseT3ThreadResponse("not json")).toBeUndefined();
      expect(parseT3ThreadResponse("   ")).toBeUndefined();
    });
  });

  describe("asT3CliError", () => {
    test("handles exit code 2 (waiting for user input)", () => {
      const err = asT3CliError({code: 2, stderr: "needs confirmation"});
      expect(err).toBeInstanceOf(AgentError);
      expect(err?.backend).toBe("t3");
      expect(err?.message).toContain("waiting for user input");
      expect(err?.message).toContain("needs confirmation");
    });

    test("flags rate limits from stdout JSON or stderr", () => {
      const jsonErr = asT3CliError({
        stdout: JSON.stringify({error: "Quota exceeded for model"}),
      });
      expect(jsonErr?.isRateLimited).toBe(true);
      expect(jsonErr?.apiErrorStatus).toBe(429);

      const stderrErr = asT3CliError({
        stderr: "rate limit reached",
      });
      expect(stderrErr?.isRateLimited).toBe(true);
      expect(stderrErr?.apiErrorStatus).toBe(429);

      const plainStderrErr = asT3CliError({
        code: 1,
        stderr: "Pass modelSelection: the project has no default model.",
      });
      expect(plainStderrErr).toBeInstanceOf(AgentError);
      expect(plainStderrErr?.backend).toBe("t3");
      expect(plainStderrErr?.isRateLimited).toBe(false);
      expect(plainStderrErr?.message).toBe(
        "Pass modelSelection: the project has no default model.",
      );
    });
  });

  describe("runT3", () => {
    test("passes prompt over stdin and returns parsed result", async () => {
      const calls: Array<{file: string; args: string[]; stdin?: string}> = [];
      const mockExecutor: T3CommandExecutor = async (file, args, options) => {
        calls.push({file, args, stdin: options.stdin});
        return {
          stdout: JSON.stringify({
            threadId: "thread-abc",
            reply: "{\"hebrew\":\"foo\",\"english\":\"bar\"}",
            model: "gemini-helium",
          }),
          stderr: "",
        };
      };
      setT3CommandExecutorForTesting(mockExecutor);
      process.env.T3_CLI_PATH = "/custom/t3";
      process.env.T3_PROJECT = "/my/project";

      const result = await runT3("Translate Rashi on Zevachim 2a:1:1", {
        model: "antigravity_acct/gemini-helium?thought_level=medium",
      });

      expect(calls).toHaveLength(1);
      expect(calls[0].file).toBe("/custom/t3");
      expect(calls[0].args).toEqual([
        "thread",
        "start",
        "--title",
        "RSI: Rashi on Zevachim 2a:1:1",
        "--provider",
        "antigravity_acct",
        "--model",
        "gemini-helium",
        "--option",
        "thought_level=medium",
        "--wait",
        "--json",
        "/my/project",
        "-",
      ]);
      expect(calls[0].stdin).toBe("Translate Rashi on Zevachim 2a:1:1");
      expect(result).toMatchObject({
        text: "{\"hebrew\":\"foo\",\"english\":\"bar\"}",
        model: "gemini-helium",
        sessionId: "thread-abc",
        toolUses: [],
      });
    });

    test("resumes an existing thread with t3 thread send", async () => {
      const calls: Array<{file: string; args: string[]; stdin?: string}> = [];
      setT3CommandExecutorForTesting(async (file, args, options) => {
        calls.push({file, args, stdin: options.stdin});
        return {
          stdout: JSON.stringify({
            threadId: "thread-existing",
            text: "{\"valid\":true}",
          }),
          stderr: "",
        };
      });

      const result = await runT3("Next prompt", {
        sessionId: "thread-existing",
        resumeSession: true,
        model: "default",
      });

      expect(calls[0].args).toEqual([
        "thread",
        "send",
        "--wait",
        "--json",
        "thread-existing",
        "-",
      ]);
      expect(result.sessionId).toBe("thread-existing");
      expect(result.text).toBe("{\"valid\":true}");
    });

    test("falls back to t3 thread show when reply text is omitted from start response", async () => {
      const calls: string[][] = [];
      setT3CommandExecutorForTesting(async (_file, args) => {
        calls.push(args);
        if (args[1] === "start") {
          return {
            stdout: JSON.stringify({threadId: "thread-show-test"}),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({
            thread: {threadId: "thread-show-test", model: "claude-sonnet-5-5"},
            messages: [
              {role: "user", text: "prompt"},
              {role: "assistant", text: "{\"hebrew\":\"x\",\"english\":\"y\"}"},
            ],
            error: null, // eslint-disable-line unicorn/no-null
          }),
          stderr: "",
        };
      });

      const result = await runT3("Prompt", {model: "default"});

      expect(calls).toHaveLength(2);
      expect(calls[0][1]).toBe("start");
      expect(calls[1]).toEqual([
        "thread",
        "show",
        "--messages",
        "5",
        "--json",
        "thread-show-test",
      ]);
      expect(result.text).toBe("{\"hebrew\":\"x\",\"english\":\"y\"}");
      expect(result.model).toBe("claude-sonnet-5-5");
    });

    test("throws cancelled AgentError immediately when signal is already aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(runT3("Prompt", {signal: controller.signal})).rejects.toMatchObject({
        name: "AgentError",
        backend: "t3",
        isCancelled: true,
      });
    });

    test("prepares image attachments and references them in stdin prompt", async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-img-test-"));
      const imagePath = path.join(tempDir, "diagram.png");
      let capturedPrompt = "";
      setT3CommandExecutorForTesting(async (_file, _args, options) => {
        capturedPrompt = options.stdin ?? "";
        return {
          stdout: JSON.stringify({threadId: "t-img", reply: "{\"valid\":true}"}),
          stderr: "",
        };
      });
      try {
        await runT3("Describe diagram", {
          model: "default",
          images: [{
            placeholder: "IMAGE_PLACEHOLDER_0",
            dataUri: `data:image/png;base64,${Buffer.from("fake-png").toString("base64")}`,
            extension: "png",
            filePath: imagePath,
            buffer: Buffer.from("fake-png"),
            mediaType: "image/png",
            base64Data: Buffer.from("fake-png").toString("base64"),
          }],
        });
        expect(fs.existsSync(imagePath)).toBe(true);
        expect(capturedPrompt).toContain(imagePath);
      } finally {
        fs.rmSync(tempDir, {recursive: true, force: true});
      }
    });

    test("maps JSON error with rate limit to rate-limited AgentError", async () => {
      setT3CommandExecutorForTesting(async () => ({
        stdout: JSON.stringify({threadId: "t-rl", error: "Resource exhausted"}),
        stderr: "",
      }));

      await expect(runT3("Prompt", {model: "default"})).rejects.toMatchObject({
        name: "AgentError",
        backend: "t3",
        isRateLimited: true,
        apiErrorStatus: 429,
      });
    });

    test("maps timeout error to AgentError", async () => {
      setT3CommandExecutorForTesting(async () => {
        const error = new Error("Command timed out after 5000ms") as Error & {code?: string};
        error.code = "ETIMEDOUT";
        throw error;
      });

      await expect(runT3("Prompt", {model: "default", timeoutMs: 5000})).rejects.toMatchObject({
        name: "AgentError",
        backend: "t3",
        message: "Agent execution timed out after 5s",
      });
    });
  });
});
