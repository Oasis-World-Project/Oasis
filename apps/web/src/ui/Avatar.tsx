// 头像：AI 是一个 App 图标（圆角方块，染它的光色，中间是它家的白色标志；光色来自模型目录数据），在忙时身后发光；
// 真人传了头像就是那张图，没传是通讯录那样的字母头像（一种颜色 + 白色首字）。
interface AiAvatarProps {
  mono: string;
  glow: string;
  /** 它家的标志（ui/ai-logos.ts 的 logoOf）：有就画白色的标志，没有就写字母 */
  logo?: string | undefined;
  size?: number;
  glowing?: boolean;
}

export function AiAvatar({ mono, glow, logo, size = 36, glowing = false }: AiAvatarProps) {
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
        className={`app-icon relative flex size-full items-center justify-center font-semibold tracking-[-0.02em] text-on-accent [text-shadow:0_1px_1px_var(--oasis-scrim)] ${
          cjk ? 'font-sans' : 'font-display'
        }`}
        style={{
          // 像一个 App 图标：超椭圆方块，它的光色从上往下由浅到深，白色的字
          fontSize,
          ['--icon-fill' as string]: `linear-gradient(180deg, color-mix(in srgb, ${glow} 86%, var(--oasis-on-accent)), color-mix(in srgb, ${glow} 80%, var(--oasis-icon-deepen)))`,
        }}
      >
        {logo ? (
          // 标志是单色的 SVG：当成蒙版，铺白色，和别家的标志一个样子
          <span
            className="block size-[56%] bg-on-accent drop-shadow-[0_1px_1px_var(--oasis-scrim)]"
            style={{
              maskImage: `url("${logo}")`,
              maskSize: 'contain',
              maskRepeat: 'no-repeat',
              maskPosition: 'center',
            }}
          />
        ) : (
          mono
        )}
      </span>
    </span>
  );
}

/**
 * AI 的线条版图标：只有这家的 logo，不带方块，染当前字色（默认蓝色强调色）——
 * 和侧栏一级入口的线条图标一个样子，放在侧栏这种一排小图标的地方。App 图标版是上面的 AiAvatar。
 * 没有 logo 时是一个描边的小圆角方块，里面两个字母。
 */
export function AiGlyph({
  mono,
  logo,
  size = 18,
  className = 'text-accent',
}: {
  mono: string;
  logo?: string;
  size?: number;
  className?: string;
}) {
  if (logo) {
    return (
      <span
        aria-hidden="true"
        className={`block shrink-0 bg-current ${className}`}
        style={{
          width: size,
          height: size,
          maskImage: `url("${logo}")`,
          maskSize: 'contain',
          maskRepeat: 'no-repeat',
          maskPosition: 'center',
        }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-[5px] border-[1.6px] border-current font-display font-semibold leading-none ${className}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    >
      {mono.slice(0, 2)}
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
