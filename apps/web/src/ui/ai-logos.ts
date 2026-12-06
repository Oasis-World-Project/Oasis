// 各家 AI 的标志（@lobehub/icons-static-svg 的单色版，MIT），给 App 图标用：一律画成白色、放在它自己光色的圆角方块上，
// 一套统一的样子（ui/Avatar.tsx 的 AiAvatar）。对话 AI 按型号清单里的 key 找，工具型号按厂商找；找不到就还是写字母。
import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg?url';
import bfl from '@lobehub/icons-static-svg/icons/bfl.svg?url';
import bytedance from '@lobehub/icons-static-svg/icons/bytedance.svg?url';
import claude from '@lobehub/icons-static-svg/icons/claude.svg?url';
import deepseek from '@lobehub/icons-static-svg/icons/deepseek.svg?url';
import doubao from '@lobehub/icons-static-svg/icons/doubao.svg?url';
import elevenlabs from '@lobehub/icons-static-svg/icons/elevenlabs.svg?url';
import fishaudio from '@lobehub/icons-static-svg/icons/fishaudio.svg?url';
import gemini from '@lobehub/icons-static-svg/icons/gemini.svg?url';
import google from '@lobehub/icons-static-svg/icons/google.svg?url';
import grok from '@lobehub/icons-static-svg/icons/grok.svg?url';
import hunyuan from '@lobehub/icons-static-svg/icons/hunyuan.svg?url';
import kimi from '@lobehub/icons-static-svg/icons/kimi.svg?url';
import meshy from '@lobehub/icons-static-svg/icons/meshy.svg?url';
import meta from '@lobehub/icons-static-svg/icons/meta.svg?url';
import microsoft from '@lobehub/icons-static-svg/icons/microsoft.svg?url';
import minimax from '@lobehub/icons-static-svg/icons/minimax.svg?url';
import mistral from '@lobehub/icons-static-svg/icons/mistral.svg?url';
import moonshot from '@lobehub/icons-static-svg/icons/moonshot.svg?url';
import nvidia from '@lobehub/icons-static-svg/icons/nvidia.svg?url';
import openai from '@lobehub/icons-static-svg/icons/openai.svg?url';
import qwen from '@lobehub/icons-static-svg/icons/qwen.svg?url';
import recraft from '@lobehub/icons-static-svg/icons/recraft.svg?url';
import runway from '@lobehub/icons-static-svg/icons/runway.svg?url';
import stepfun from '@lobehub/icons-static-svg/icons/stepfun.svg?url';
import tripo from '@lobehub/icons-static-svg/icons/tripo.svg?url';
import wenxin from '@lobehub/icons-static-svg/icons/wenxin.svg?url';
import xiaomimimo from '@lobehub/icons-static-svg/icons/xiaomimimo.svg?url';
import zai from '@lobehub/icons-static-svg/icons/zai.svg?url';

/** 对话 AI（型号清单的 key）→ 标志 */
const BY_KEY: Readonly<Record<string, string>> = {
  claude: claude,
  gpt: openai,
  gemini: gemini,
  grok: grok,
  muse: meta,
  qwen: qwen,
  mistral: mistral,
  nemotron: nvidia,
  ernie: wenxin,
  kimi: kimi,
  minimax: minimax,
  glm: zai,
  deepseek: deepseek,
  doubao: doubao,
  hunyuan: hunyuan,
};
/** 工具型号（生图、视频、配音……）按厂商 → 标志 */
const BY_VENDOR: Readonly<Record<string, string>> = {
  Anthropic: anthropic,
  OpenAI: openai,
  Google: google,
  xAI: grok,
  Meta: meta,
  阿里巴巴: qwen,
  'Mistral AI': mistral,
  NVIDIA: nvidia,
  百度: wenxin,
  月之暗面: moonshot,
  MiniMax: minimax,
  智谱: zai,
  深度求索: deepseek,
  字节跳动: bytedance,
  腾讯: hunyuan,
  'Black Forest Labs': bfl,
  ElevenLabs: elevenlabs,
  'Fish Audio': fishaudio,
  Meshy: meshy,
  Recraft: recraft,
  Runway: runway,
  小米: xiaomimimo,
  微软: microsoft,
  阶跃星辰: stepfun,
  VAST: tripo,
};

/** 一个 AI（或工具型号）的标志的地址；没有就是 undefined（头像上写字母） */
export function logoOf(ai: { key?: string; vendor?: string } | undefined): string | undefined {
  if (!ai) return undefined;
  return (ai.key ? BY_KEY[ai.key] : undefined) ?? (ai.vendor ? BY_VENDOR[ai.vendor] : undefined);
}
