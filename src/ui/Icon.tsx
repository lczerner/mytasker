// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The line icons of the Czerner Apps design language (czerner-apps-ui). Inline SVG elements, no
// innerHTML: the CSP has Trusted Types. An icon is decoration: put a word next to it, or give an
// icon-only button an aria-label.
import { ICONS, type IconName } from 'czerner-apps-ui/icons';

export type { IconName };

export function Icon({ name, large }: { name: IconName; large?: boolean }) {
  return (
    <svg class={large ? 'icon icon-lg' : 'icon'} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {ICONS[name].map((s, i) =>
        'd' in s ? <path key={i} d={s.d} /> : 'r' in s ? <circle key={i} cx={s.cx} cy={s.cy} r={s.r} /> : <rect key={i} x={s.x} y={s.y} width={s.width} height={s.height} rx={s.rx} />,
      )}
    </svg>
  );
}
