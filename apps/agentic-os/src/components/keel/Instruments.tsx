import s from './Keel.module.css';

export function Mark() {
  return (
    <svg className={s.mark} viewBox="0 0 158 36" fill="none" aria-hidden="true">
      <path d="M1 30 20 3h13L14 30zm18 0L34 9v12l-7 9z" fill="#78e9f4" />
      <path d="M1 32h33" stroke="#78e9f4" />
      <path
        d="M50 6v24m19-24L50 19l19 11M97 7H78v22h19M78 18h15m32-11h-19v22h19m-19-11h15m14-12v23h22"
        stroke="#e2f0f5"
        strokeWidth="4"
        strokeLinejoin="bevel"
      />
    </svg>
  );
}
const angle = (fraction: number) => Math.PI * (0.84 + fraction * 1.32);
const point = (a: number, radius: number) =>
  [90 + Math.cos(a) * radius, 86 + Math.sin(a) * radius].map((x) => x.toFixed(2)).join(' ');
const arc = (from: number, to: number, r: number) =>
  'M' +
  point(angle(from), r) +
  ' A' +
  r +
  ' ' +
  r +
  ' 0 ' +
  Number((to - from) * 1.32 > 1) +
  ' 1 ' +
  point(angle(to), r);
const scale = Array.from({ length: 61 }, (_, i) => {
  const a = angle(i / 60);
  return (
    <path key={i} stroke={i % 5 ? '#486572' : '#a2bcc6'} d={'M' + point(a, i % 5 ? 75 : 71) + 'L' + point(a, 80)} />
  );
});
export function PlanDial({ done, total }: { done: number; total: number }) {
  if (!total) return <span className={s.dim}>No plan reported</span>;
  return (
    <svg role="img" aria-label={done + ' of ' + total + ' steps done'} viewBox="0 0 180 142" fill="none">
      {scale}
      {total > 12 ? (
        <>
          <path d={arc(0, 1, 63)} stroke="#334f5d" strokeWidth="8" />
          {done > 0 && <path d={arc(0, done / total, 63)} stroke="#72e1ee" strokeWidth="8" />}
        </>
      ) : (
        Array.from({ length: total }, (_, i) => (
          <path
            key={i}
            d={arc((i + 0.035) / total, (i + 0.965) / total, 63)}
            stroke={i < done ? '#72e1ee' : '#334f5d'}
            strokeWidth="8"
          />
        ))
      )}
      <path d={arc(0, 1, 52)} stroke="#4a626e" />
      <path d="M4 86h22m128 0h22" stroke="#8aaebb" />
      <text
        x="90"
        y="88"
        textAnchor="middle"
        fill="#e8f4f8"
        fontFamily="var(--mono)"
        fontSize={total >= 100 ? 20 : total > 9 ? 26 : 34}
      >
        {done}
        <tspan fontSize={total >= 100 ? 15 : 20} fill="#9eb6c5">
          {' '}
          / {total}
        </tspan>
      </text>
      <text
        x="90"
        y="111"
        textAnchor="middle"
        fill="#a9c3cb"
        letterSpacing="1.5"
        fontSize="11"
        fontFamily="var(--mono)"
      >
        STEPS DONE
      </text>
    </svg>
  );
}
