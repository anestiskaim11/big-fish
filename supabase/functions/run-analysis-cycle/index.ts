const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const STEP_TIMEOUT_MS = 120_000;

type StepResult = {
  step: string;
  ok: boolean;
  status: number;
  status_text: string;
  body: unknown;
  elapsed_ms: number;
};

type DownstreamAuth = {
  authorization: string;
  apikey: string;
};

async function callFunction(
  functionName: string,
  payload: Record<string, unknown>,
  auth: DownstreamAuth,
): Promise<StepResult> {
  const started = Date.now();
  const response = await fetch(`${SUPABASE_URL}/functions/v1/${functionName}`, {
    method: "POST",
    headers: {
      Authorization: auth.authorization,
      apikey: auth.apikey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
  });

  let parsed: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  return {
    step: functionName,
    ok: response.ok,
    status: response.status,
    status_text: response.statusText,
    body: parsed,
    elapsed_ms: Date.now() - started,
  };
}

Deno.serve(async (req) => {
  try {
    const cycleId = crypto.randomUUID();
    const steps: StepResult[] = [];
    const authHeader = req.headers.get("authorization");
    const apiKeyHeader = req.headers.get("apikey");
    const downstreamAuth: DownstreamAuth = {
      authorization: authHeader ?? `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      apikey: apiKeyHeader ?? SUPABASE_SERVICE_ROLE_KEY,
    };

    const ingestSequence: Array<{ name: string; payload: Record<string, unknown> }> = [
      { name: "fetch-news", payload: {} },
      { name: "fetch-candles", payload: {} },
    ];

    for (const step of ingestSequence) {
      const result = await callFunction(step.name, step.payload, downstreamAuth);
      steps.push(result);
      if (!result.ok) {
        console.error("run-analysis-cycle failed ingest step", { cycleId, result });
        return new Response(JSON.stringify({
          ok: false,
          cycle_id: cycleId,
          failed_step: step.name,
          steps,
        }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    return new Response(JSON.stringify({
      ok: true,
      cycle_id: cycleId,
      steps,
    }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("run-analysis-cycle unhandled exception", { error: message });
    return new Response(JSON.stringify({
      ok: false,
      error: message,
    }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
