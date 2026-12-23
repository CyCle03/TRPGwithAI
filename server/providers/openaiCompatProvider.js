'use strict';

const { assertSafeExternalUrl } = require('../urlGuard');

/**
 * OpenAI 호환(chat/completions) provider 팩토리.
 * OpenAI, DeepSeek, xAI(Grok) 등 OpenAI 호환 엔드포인트를 base URL로 지원한다.
 * Node 20 내장 fetch 사용(추가 의존성 없음). Structured Outputs 대신
 * response_format=json_object + 프롬프트에 JSON 형식을 명시하는 방식.
 */

const GM_JSON_HINT_KO = `반드시 아래 JSON 객체 하나로만 응답하라(설명·마크다운·코드블록 없이 순수 JSON):
{
  "narration": "플레이어에게 보여줄 서사(한국어)",
  "action": {
    "type": "roll | update_state | none 중 하나",
    "move": "무브 이름 문자열 또는 null",
    "stat": "STR/DEX/CON/INT/WIS/CHA 중 하나 또는 null",
    "reason": "짧은 이유 문자열 또는 null",
    "hpDelta": 정수 또는 null,
    "coinDelta": 정수(돈 획득 +, 소모 −, 없으면 0),
    "addItems": ["아이템 이름", ...],
    "removeItems": ["아이템 이름", ...],
    "enemies": [{"name":"이름","hp":"상태서술","note":"특징"}] 또는 null,
    "companions": [{"name":"이름","hp":"상태서술","note":"특징"}] 또는 null,
    "xpGain": 정수(대부분 0)
  }
}`;

const GM_JSON_HINT_EN = `Respond with exactly one JSON object in the following shape (raw JSON only, with no explanation, Markdown or code fence):
{
  "narration": "Narration shown to the player (in English)",
  "action": {
    "type": "none",
    "move": null,
    "stat": null,
    "reason": null,
    "hpDelta": null,
    "coinDelta": 0,
    "addItems": [],
    "removeItems": [],
    "enemies": null,
    "companions": null,
    "xpGain": 0
  }
}
Field requirements:
- action.type is one of "roll", "update_state" or "none".
- move, stat and reason are strings or null; stat is one of STR/DEX/CON/INT/WIS/CHA when present.
- hpDelta is an integer or null. coinDelta and xpGain are integers.
- addItems and removeItems are arrays of item-name strings.
- enemies and companions are either null or arrays of {"name":"...","hp":"...","note":"..."}. Use null when the complete current list has not changed.
All player-visible strings in narration, move, reason, items, enemies and companions must be in English, even if earlier conversation content is Korean.`;

const SUGGEST_JSON_HINTS = {
  ko: `반드시 아래 JSON 형식으로만 응답하라: {"suggestions": ["행동1", "행동2", "행동3"]}`,
  en: `Respond only in this JSON shape: {"suggestions": ["action 1 in English", "action 2 in English", "action 3 in English"]}`,
};

function gmJsonHint(lang) {
  return lang === 'en' ? GM_JSON_HINT_EN : GM_JSON_HINT_KO;
}

function suggestJsonHint(lang) {
  return lang === 'en' ? SUGGEST_JSON_HINTS.en : SUGGEST_JSON_HINTS.ko;
}

function toOpenAIMessages(system, messages) {
  return [
    { role: 'system', content: system },
    ...messages.map((m) => ({ role: m.role, content: m.content })),
  ];
}

/**
 * /chat/completions 요청 몸통. 단발(chat)과 스트리밍(chatStream)이 함께 쓴다.
 *
 * 둘이 같은 조립을 각자 하고 있었다 — 특히 `noThink` 는 추론형 모델이 생각에만
 * 토큰을 쓰고 본문을 못 내는 것을 막는 옵션인데, 한쪽에만 넣으면 그 경로에서만
 * 빈 응답이 돌아온다.
 */
function buildChatBody({ model, defaultModel, systemText, messages, jsonMode, maxTokens, noThink, stream }) {
  const body = {
    model: model || defaultModel,
    messages: toOpenAIMessages(systemText, messages),
  };
  if (stream) body.stream = true;
  if (jsonMode) body.response_format = { type: 'json_object' };
  if (maxTokens) body.max_tokens = maxTokens;
  if (noThink) {
    // 추론형 모델의 사고 단계를 끈다. 지원하지 않는 서버는 무시한다.
    body.think = false;
    body.reasoning_effort = 'none';
  }
  return body;
}

/** 어느 OpenAI 호환 서버든 같은 헤더를 받는다. */
function chatHeaders(apiKey) {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
}

async function chat(
  baseURL,
  apiKey,
  model,
  defaultModel,
  systemText,
  messages,
  jsonMode = true,
  maxTokens,
  timeoutMs = 0,
  noThink = false
) {
  let res;
  const ctl = timeoutMs ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const body = buildChatBody({ model, defaultModel, systemText, messages, jsonMode, maxTokens, noThink });
    res = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: chatHeaders(apiKey),
      body: JSON.stringify(body),
      signal: ctl ? ctl.signal : undefined,
    });
  } catch (e) {
    if (e.name === 'AbortError') {
      throw new Error('응답 시간이 너무 오래 걸려 중단했습니다. 잠시 후 다시 시도해주세요.');
    }
    throw new Error('네트워크 오류: ' + e.message);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`API 오류 ${res.status}: ${t.slice(0, 160)}`);
  }
  const data = await res.json();
  const msg = data?.choices?.[0]?.message || {};
  const content = msg.content;
  if (!content) {
    // 추론형 모델이 사고(reasoning)에만 토큰을 다 쓰고 본문을 못 낸 경우
    if (msg.reasoning || msg.reasoning_content) {
      throw new Error(
        '모델이 생각만 하다 답변을 내지 못했습니다. 추론(thinking) 없는 모델(예: gemma3, qwen2.5)로 바꾸는 걸 권장합니다.'
      );
    }
    throw new Error('응답이 비어 있습니다.');
  }
  return content;
}

/**
 * 스트리밍 채팅(SSE). 생성되는 대로 onChunk(조각)을 부르고, 마지막에 전체 텍스트를 반환한다.
 * CPU 로컬 모델처럼 느린 경우 체감 대기시간을 크게 줄인다.
 */
async function chatStream(
  baseURL,
  apiKey,
  model,
  defaultModel,
  systemText,
  messages,
  maxTokens,
  timeoutMs,
  noThink,
  onChunk
) {
  const ctl = new AbortController();
  const timer = timeoutMs ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  let res;
  try {
    const body = buildChatBody({ model, defaultModel, systemText, messages, maxTokens, noThink, stream: true });
    res = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: chatHeaders(apiKey),
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
  } catch (e) {
    if (timer) clearTimeout(timer);
    if (e.name === 'AbortError') throw new Error('응답 시간이 너무 오래 걸려 중단했습니다.');
    throw new Error('네트워크 오류: ' + e.message);
  }
  if (!res.ok) {
    if (timer) clearTimeout(timer);
    const t = await res.text().catch(() => '');
    throw new Error(`API 오류 ${res.status}: ${t.slice(0, 160)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  // 첫 조각이 오지 않고 멈춰 있는 경우를 따로 잡는다(무한 대기 방지).
  const STALL_MS = Number(process.env.LOCAL_LLM_STALL_MS || 120000);
  let stallTimer = setTimeout(() => ctl.abort(), STALL_MS);
  const bumpStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => ctl.abort(), STALL_MS);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bumpStall();
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || ''; // 마지막 조각은 다음 청크와 이어붙인다
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          const delta = j.choices && j.choices[0] && j.choices[0].delta;
          const piece = delta && delta.content;
          if (piece) {
            full += piece;
            if (onChunk) onChunk(piece);
          }
        } catch (_) {
          /* 불완전한 JSON 조각은 무시 */
        }
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      throw new Error(
        full.trim()
          ? '응답이 도중에 끊겼습니다.'
          : '모델이 응답을 시작하지 못했습니다(시간 초과). 서버 로컬 AI가 과부하이거나 모델을 불러오는 중일 수 있어요.'
      );
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    clearTimeout(stallTimer);
  }
  if (!full.trim()) throw new Error('응답이 비어 있습니다.');
  return full;
}

/** baseURL 정규화: 뒤 슬래시 제거. */
function normBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

/**
 * 하나의 OpenAI 호환 provider 객체를 만든다.
 * @param {object} p
 * @param {string|null} p.baseURL  고정 엔드포인트. dynamicBaseURL=true면 호출 시 인자로 받음.
 * @param {boolean} [p.dynamicBaseURL]  Ollama·자체 호스팅처럼 사용자가 baseURL을 지정하는 경우.
 */
function makeProvider({
  name,
  baseURL,
  defaultModel,
  dynamicBaseURL = false,
  keyOptional = false, // 서버가 운영하는 로컬 모델 등, 사용자 키가 필요 없는 경우
  timeoutMs = 0, // CPU 추론처럼 느린 엔드포인트용 상한
  autoNoThink = false, // qwen3류 추론 모델의 <think> 낭비를 끄기
}) {
  // 추론(thinking) 모델만 판별한다. gemma3처럼 추론이 없는 모델에 think 관련 파라미터를
  // 보내면 서버가 거부하거나 응답이 멈출 수 있으므로 절대 보내지 않는다.
  const isReasoningModel = (model) =>
    /qwen3|deepseek-r1|\br1\b|reason|think/i.test(String(model || defaultModel));
  const noThinkFor = (model) => autoNoThink && isReasoningModel(model);
  const withNoThink = (system, model) => (noThinkFor(model) ? `${system}\n/no_think` : system);
  const resolveBase = async (callBaseURL) => {
    const b = dynamicBaseURL ? normBase(callBaseURL) : baseURL;
    if (!b) throw new Error(`${name} 엔드포인트 주소(baseURL)를 설정에서 입력하세요. 예: http://호스트:11434/v1`);
    if (dynamicBaseURL) await assertSafeExternalUrl(b);
    return b;
  };
  const resolveKey = (apiKey) => {
    if (dynamicBaseURL || keyOptional) return apiKey || 'local'; // 인증 불필요 → 더미 토큰
    if (!apiKey) throw new Error(`${name} API 키가 없습니다. 설정에서 본인 키를 등록하세요.`);
    return apiKey;
  };
  return {
    name,
    DEFAULT_MODEL: defaultModel,
    async generate({ apiKey, model, baseURL: cbu, staticSystem, dynamicSystem, messages, lang }) {
      const system = `${staticSystem}\n\n${dynamicSystem}\n\n${gmJsonHint(lang)}`;
      return chat(await resolveBase(cbu), resolveKey(apiKey), model, defaultModel, system, messages, true, undefined, timeoutMs);
    },
    async generateSuggestions({ apiKey, model, baseURL: cbu, staticSystem, dynamicSystem, messages, lang }) {
      const system = `${staticSystem}\n\n${dynamicSystem}\n\n${suggestJsonHint(lang)}`;
      const text = await chat(await resolveBase(cbu), resolveKey(apiKey), model, defaultModel, system, messages, true, undefined, timeoutMs);
      try {
        const obj = JSON.parse(text);
        return JSON.stringify(obj.suggestions || []);
      } catch (_) {
        return '[]';
      }
    },
    // 캐릭터 챗: JSON 모드 없이 일반 텍스트
    async generateChat({ apiKey, model, baseURL: cbu, system, messages, maxTokens }) {
      return chat(
        await resolveBase(cbu),
        resolveKey(apiKey),
        model,
        defaultModel,
        withNoThink(system, model),
        messages,
        false,
        maxTokens,
        timeoutMs,
        noThinkFor(model)
      );
    },
    /** 스트리밍 캐릭터 챗 — 생성되는 대로 onChunk로 흘려보낸다. */
    async generateChatStream({ apiKey, model, baseURL: cbu, system, messages, maxTokens, onChunk }) {
      return chatStream(
        await resolveBase(cbu),
        resolveKey(apiKey),
        model,
        defaultModel,
        withNoThink(system, model),
        messages,
        maxTokens,
        timeoutMs,
        noThinkFor(model),
        onChunk
      );
    },
    /** 사용 가능한 모델 목록 (OpenAI 호환 GET /models). 로컬(Ollama)은 키 없이도 가능. */
    async listModels({ apiKey, baseURL: cbu }) {
      const base = await resolveBase(cbu);
      const res = await fetch(`${base}/models`, {
        headers: { Authorization: `Bearer ${resolveKey(apiKey)}` },
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`모델 목록 조회 실패 ${res.status}: ${t.slice(0, 140)}`);
      }
      const data = await res.json();
      return (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean);
    },
  };
}

module.exports = { makeProvider };
