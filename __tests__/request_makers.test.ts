import {fetch} from "../fetch";
import {RealRequestMaker} from "../request_makers";

jest.mock("../fetch", () => ({
  fetch: jest.fn(),
}));

const mockedFetch = fetch as unknown as jest.Mock;

describe("RealRequestMaker", () => {
  const originalApiKey = process.env.SEFARIA_API_KEY;

  beforeEach(() => {
    mockedFetch.mockReset();
    mockedFetch.mockResolvedValue({
      json: () => Promise.resolve({ok: true}),
    } as any);
  });

  afterEach(() => {
    if (originalApiKey === undefined) {
      delete process.env.SEFARIA_API_KEY;
    } else {
      process.env.SEFARIA_API_KEY = originalApiKey;
    }
  });

  test("omits x-api-key header when SEFARIA_API_KEY is unset", async () => {
    delete process.env.SEFARIA_API_KEY;

    await new RealRequestMaker().makeRequest("/calendars");

    expect(mockedFetch).toHaveBeenCalledWith(
      "https://www.sefaria.org/api/calendars",
      expect.not.objectContaining({
        headers: expect.anything(),
      }),
    );
  });

  test("omits x-api-key header when SEFARIA_API_KEY is blank", async () => {
    process.env.SEFARIA_API_KEY = "   ";

    await new RealRequestMaker().makeRequest("/calendars");

    expect(mockedFetch).toHaveBeenCalledWith(
      "https://www.sefaria.org/api/calendars",
      expect.not.objectContaining({
        headers: expect.anything(),
      }),
    );
  });

  test("sends trimmed x-api-key header when SEFARIA_API_KEY is set", async () => {
    process.env.SEFARIA_API_KEY = "  test-sefaria-key  ";

    await new RealRequestMaker().makeRequest("/calendars");

    expect(mockedFetch).toHaveBeenCalledWith(
      "https://www.sefaria.org/api/calendars",
      expect.objectContaining({
        headers: {
          "x-api-key": "test-sefaria-key",
        },
      }),
    );
  });
});
