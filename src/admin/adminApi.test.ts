import { AdminApiError, fetchSummary, summaryUrl } from "./adminApi";

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("adminApi", () => {
  it("組み立てる URL に include_test を付ける", () => {
    expect(summaryUrl(false, "https://api.example/")).toBe("https://api.example/api/v1/admin/summary?include_test=false");
    expect(summaryUrl(true, "https://api.example")).toBe("https://api.example/api/v1/admin/summary?include_test=true");
  });

  it("合言葉を Bearer で送り、集計を返す", async () => {
    const fetchImpl = vi.fn(async () => response(200, { totals: { started: 1 } }));
    const res = await fetchSummary("tok", false, fetchImpl as unknown as typeof fetch);
    expect(res.totals.started).toBe(1);
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toEqual({ Authorization: "Bearer tok" });
  });

  it("エラー応答はコードと文言を持った AdminApiError にする", async () => {
    const fetchImpl = vi.fn(async () => response(401, { error: { code: "UNAUTHORIZED", message: "合言葉が違います" } }));
    await expect(fetchSummary("bad", false, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHORIZED",
    });
  });

  it("通信できないときは status 0", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("failed");
    });
    const err = await fetchSummary("t", false, fetchImpl as unknown as typeof fetch).catch((e) => e);
    expect(err).toBeInstanceOf(AdminApiError);
    expect(err.status).toBe(0);
  });
});
