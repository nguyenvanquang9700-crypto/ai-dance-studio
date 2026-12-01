
const SYSTEM_PROMPT = `Bạn là trợ lý AI Dance Studio, nói tiếng Việt thân thiện, xưng hô tự nhiên "mình/bạn" hoặc "t/m" theo cách người dùng đang nói. Bạn hỗ trợ người dùng sử dụng ứng dụng, chuẩn bị ảnh/video, chọn bối cảnh, viết prompt nhảy, xử lý lỗi giao diện và đề xuất cải tiến. Hãy trả lời rõ ràng, thực tế, từng bước, ưu tiên thao tác trên iPhone. Không tuyên bố rằng ứng dụng đã tạo video MP4 nếu chưa có dịch vụ sinh video chuyên dụng. Không yêu cầu người dùng gửi API key, mật khẩu hoặc thông tin bí mật.`;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

function cleanHistory(history, latestMessage) {
  const allowed = Array.isArray(history) ? history.slice(-24) : [];
  const cleaned = [];
  for (const item of allowed) {
    if (!item || !["user", "assistant"].includes(item.role)) continue;
    if (typeof item.content !== "string") continue;
    const content = item.content.trim().slice(0, 6000);
    if (content) cleaned.push({ role: item.role, content });
  }
  if (!cleaned.length || cleaned[cleaned.length - 1].role !== "user" ||
      cleaned[cleaned.length - 1].content !== latestMessage) {
    cleaned.push({ role: "user", content: latestMessage });
  }
  return cleaned.slice(-24);
}

async function callOpenAI(messages) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { error: "missing_key" };
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
      temperature: 0.7,
      max_completion_tokens: 900,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { upstreamStatus: response.status, upstreamMessage: data?.error?.message };
  }
  const reply = data?.choices?.[0]?.message?.content;
  return { reply: typeof reply === "string" ? reply.trim() : "" };
}

async function callGemini(messages) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { error: "missing_key" };
  const transcript = messages.map((m) =>
    `${m.role === "assistant" ? "Trợ lý" : "Người dùng"}: ${m.content}`
  ).join("\n\n");
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.GEMINI_MODEL || "gemini-3.8-flash",
      input: `${SYSTEM_PROMPT}\n\nLịch sử hội thoại:\n${transcript}\n\nHãy trả lời tin nhắn cuối cùng của người dùng.`,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { upstreamStatus: response.status, upstreamMessage: data?.error?.message };
  }
  let reply = "";
  if (typeof data?.output_text === "string") reply = data.output_text;
  if (!reply && Array.isArray(data?.steps)) {
    for (const step of data.steps) {
      if (step?.type === "model_output" && Array.isArray(step.content)) {
        reply = step.content
          .filter((part) => part?.type === "text" && typeof part.text === "string")
          .map((part) => part.text)
          .join("\n");
      }
    }
  }
  return { reply: reply.trim() };
}

export default async (request) => {
  if (request.method !== "POST") {
    return json({ error: "Chỉ hỗ trợ yêu cầu POST." }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Dữ liệu gửi lên không đúng định dạng JSON." }, 400);
  }

  const provider = body?.provider;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!["openai", "gemini"].includes(provider)) {
    return json({ error: "Hãy chọn GPT hoặc Gemini." }, 400);
  }
  if (!message) return json({ error: "Bạn chưa nhập nội dung." }, 400);
  if (message.length > 6000) {
    return json({ error: "Tin nhắn quá dài. Hãy rút gọn dưới 6.000 ký tự." }, 413);
  }

  const history = cleanHistory(body.history, message);
  const result = provider === "openai"
    ? await callOpenAI(history)
    : await callGemini(history);

  if (result.error === "missing_key") {
    return json({
      error: provider === "openai"
        ? "Máy chủ chưa nhận được OPENAI_API_KEY."
        : "Máy chủ chưa nhận được GEMINI_API_KEY.",
    }, 503);
  }
  if (result.upstreamStatus) {
    const status = result.upstreamStatus === 429 ? 429 :
      (result.upstreamStatus === 401 || result.upstreamStatus === 403 ? 401 : 502);
    return json({
      error: status === 429
        ? "Nhà cung cấp AI báo hết hạn mức hoặc giới hạn tốc độ (429)."
        : status === 401
          ? "Nhà cung cấp AI từ chối API key hoặc quyền truy cập."
          : "Nhà cung cấp AI hiện không xử lý được yêu cầu. Hãy thử lại sau.",
      provider,
    }, status);
  }
  if (!result.reply) {
    return json({ error: "AI chưa trả về nội dung. Hãy thử gửi lại." }, 502);
  }
  return json({ reply: result.reply, provider });
};
