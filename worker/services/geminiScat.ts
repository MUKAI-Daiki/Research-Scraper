export type ScatTargetStep = 'step1' | 'step2' | 'step3' | 'step4' | 'questions' | 'all';

export type ScatDraftFields = Partial<
  Record<'step1' | 'step2' | 'step3' | 'step4' | 'questions', string>
>;

export interface ScatPrototypeInput {
  targetStep: ScatTargetStep;
  researchQuestion?: string;
  textContent: string;
  step1?: string;
  step2?: string;
  step3?: string;
  step4?: string;
  questions?: string;
}

export class MissingGeminiApiKeyError extends Error {
  constructor() {
    super('GEMINI_API_KEY が未設定です。wrangler secret put GEMINI_API_KEY で手動登録してください。');
  }
}

const GEMINI_TIMEOUT_MS = 25_000;

const STEP_INSTRUCTIONS = `
あなたは質的研究手法 SCAT（Steps for Coding and Theorization、大谷尚）の専門指導者です。
研究対象テクスト（セグメント）について、研究者の思考のたたき台（プロトタイプ記述）を日本語で作成してください。

各段階の定義:
- step1（〈1〉テクスト中の注目すべき語句）: 研究テーマや問いに関わる語、気になる語・疑問のある語をテクストから抽出する（語句を「／」や箇条書きで簡潔に整理）。
- step2（〈2〉テクストの中の語句の言いかえ）: 〈1〉で抽出した語句を、テクスト外の表現も交えて一般化・言いかえを行う。
- step3（〈3〉左を説明するようなテクスト外の概念）: 〈2〉を説明できる概念や背景・条件・原因・結果・影響・比較・特性などを言語化する。
- step4（〈4〉テーマ・構成概念）: 〈3〉や前後の文脈全体を踏まえ、より高次のテーマや構成概念へと抽象化する。
- questions（疑問・課題の記述）: 分析を進める中で生じた問い、他データや先行文献で確認すべき点、追加調査の必要性を記録する。
`.trim();

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function buildRequestedKeysDescription(targetStep: ScatTargetStep): string {
  if (targetStep === 'all') {
    return 'step1, step2, step3, step4, questions の5キーすべてを含む JSON オブジェクトのみを返してください。';
  }
  return `"${targetStep}" キーのみを含む JSON オブジェクト（例: {"${targetStep}": "..."}）を返してください。`;
}

/**
 * Gemini API (x-goog-api-key ヘッダ認証、グラウンディング無しの純粋テキスト生成) を使って
 * SCAT 4ステップ＋疑問・課題のプロトタイプ記述を生成する。
 */
export async function generateScatPrototype(
  env: Pick<Env, 'GEMINI_API_KEY' | 'GEMINI_MODEL'>,
  input: ScatPrototypeInput,
): Promise<{ model: string; draft: ScatDraftFields }> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new MissingGeminiApiKeyError();
  }

  const model = (env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const userPrompt = [
    input.researchQuestion?.trim()
      ? `【研究テーマ・リサーチクエスチョン】\n${input.researchQuestion.trim()}`
      : '【研究テーマ・リサーチクエスチョン】\n（未設定）',
    `【対象テクスト】\n${input.textContent.slice(0, 12000)}`,
    `【既存の入力内容（参考）】`,
    `〈1〉注目すべき語句: ${input.step1?.trim() || '（未入力）'}`,
    `〈2〉語句の言いかえ: ${input.step2?.trim() || '（未入力）'}`,
    `〈3〉テクスト外の概念: ${input.step3?.trim() || '（未入力）'}`,
    `〈4〉テーマ・構成概念: ${input.step4?.trim() || '（未入力）'}`,
    `疑問・課題: ${input.questions?.trim() || '（未入力）'}`,
    '',
    '【出力指示】',
    buildRequestedKeysDescription(input.targetStep),
    '各値はマークダウン記法を使わず、そのまま分析シートの入力欄に貼り付けられる自然な日本語テキストにしてください。',
  ].join('\n');

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: STEP_INSTRUCTIONS }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.4,
      },
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errBody = await res.text();
    console.error(
      JSON.stringify({
        message: 'Gemini SCAT API error',
        model,
        status: res.status,
        body: errBody.slice(0, 300),
      }),
    );
    throw new Error(`Gemini API returned ${res.status}`);
  }

  const json = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const rawText = json.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? '')
    .join('')
    .trim();

  if (!rawText) {
    throw new Error('Gemini API returned empty content');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stripCodeFence(rawText)) as Record<string, unknown>;
  } catch {
    throw new Error('Gemini API returned non-JSON content');
  }

  const draft: ScatDraftFields = {};
  const keys: Array<'step1' | 'step2' | 'step3' | 'step4' | 'questions'> =
    input.targetStep === 'all'
      ? ['step1', 'step2', 'step3', 'step4', 'questions']
      : [input.targetStep];

  for (const key of keys) {
    const val = parsed[key];
    if (typeof val === 'string' && val.trim()) {
      draft[key] = val.trim();
    }
  }

  if (Object.keys(draft).length === 0) {
    throw new Error('Gemini API response did not contain requested fields');
  }

  return { model, draft };
}
