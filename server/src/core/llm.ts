import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { z } from "zod";
import { config } from "../config.js";

let client: OpenAI | null = null;

export function getLLMClient(): OpenAI {
  if (!client) {
    client = new OpenAI({
      apiKey: config.LLM_API_KEY || "missing-api-key",
      baseURL: config.LLM_BASE_URL,
    });
  }
  return client;
}

/**
 * 清理模型可能包裹的 ```json ... ``` 围栏并使用 Zod 强校验
 */
export async function callStructuredJSON<T>(
  messages: ChatCompletionMessageParam[],
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  signal?: AbortSignal
): Promise<T> {
  const llm = getLLMClient();
  const completion = await llm.chat.completions.create(
    {
      model: config.LLM_MODEL,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages,
    },
    { signal }
  );

  const raw = completion.choices[0]?.message?.content ?? "{}";
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const parsed = JSON.parse(cleaned);
  return schema.parse(parsed);
}

/**
 * 带工具调用的单轮对话（供原生 ReAct 循环调用）
 */
export async function callWithTools(
  messages: ChatCompletionMessageParam[],
  tools: ChatCompletionTool[],
  signal?: AbortSignal
) {
  const llm = getLLMClient();
  const completion = await llm.chat.completions.create(
    {
      model: config.LLM_MODEL,
      temperature: 0.1,
      messages,
      tools: tools.length > 0 ? tools : undefined,
      tool_choice: tools.length > 0 ? "auto" : undefined,
    },
    { signal }
  );
  return completion.choices[0]?.message;
}

/**
 * 流式文本生成（供最终汇总与 SSE delta 推送）
 */
export async function streamText(
  messages: ChatCompletionMessageParam[],
  onDelta: (chunk: string) => void,
  signal?: AbortSignal
): Promise<string> {
  const llm = getLLMClient();
  const stream = await llm.chat.completions.create(
    {
      model: config.LLM_MODEL,
      temperature: 0.2,
      stream: true,
      messages,
    },
    { signal }
  );

  let fullText = "";
  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta?.content ?? "";
    if (delta) {
      fullText += delta;
      onDelta(delta);
    }
  }
  return fullText;
}
