// 头像：AI 是浅色圆角方块 + 各自的光色描边（光色来自模型目录数据），在忙时身后发光；
// 真人传了头像就是那张图，没传是通讯录那样的字母头像（一种颜色 + 白色首字）。
interface AiAvatarProps {
  mono: string;
  glow: string;
  size?: number;
  glowing?: boolean;
}

export function AiAvatar({ mono, glow, size = 36, glowing = false }: AiAvatarProps) {
  const cjk = /\p{Script=Han}/u.test(mono);
  const fontSize = Math.round(size * (cjk ? 0.3 : mono.length > 2 ? 0.26 : 0.34));
  return (
    <span
      aria-hidden="true"
      className="relative inline-flex shrink-0"
      style={{ width: size, height: size }}
    >
      {glowing && (
        <span
          className="absolute left-[10%] top-[18%] size-[80%] rounded-full opacity-70"
          style={{ background: glow, filter: `blur(${Math.round(size * 0.3)}px)` }}
        />
      )}
      <span
        className={`relative flex size-full items-center justify-center font-semibold tracking-[-0.03em] text-ink ${
          cjk ? 'font-sans' : 'font-display'
        }`}
        style={{
          // 圆角方块（像 App 图标）：它的光色从左上往右下淡下去，叠在最上面那层面的底色上，外圈一道同色细线
          borderRadius: Math.round(size * 0.28),
          fontSize,
          background: `linear-gradient(145deg, color-mix(in srgb, ${glow} 38%, var(--oasis-glass-active)), color-mix(in srgb, ${glow} 14%, var(--oasis-glass-active)))`,
          boxShadow: `var(--oasis-pearl-ring), inset 0 0 0 1px color-mix(in srgb, ${glow} 45%, transparent)`,
        }}
      >
        {mono}
      </span>
    </span>
  );
}

/** 真人头像的几种柔色：群里按人分（tone），不给就是自己的那种 */
const PERSON_TONES = ['bg-person-me', 'bg-person-2', 'bg-person-3', 'bg-person-4'];

export function PersonAvatar({
  label,
  size = 36,
  tone = 0,
  src,
}: {
  label: string;
  size?: number;
  tone?: number;
  /** 头像图片的地址；没有就画名字的第一个字 */
  src?: string | undefined;
}) {
  if (src)
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        className="shrink-0 rounded-full object-cover shadow-avatar-ring"
        style={{ width: size, height: size }}
      />
    );
  return (
    <span
      aria-hidden="true"
      className={`monogram flex shrink-0 items-center justify-center rounded-full font-semibold text-on-accent ${PERSON_TONES[tone % PERSON_TONES.length]}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    >
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}
