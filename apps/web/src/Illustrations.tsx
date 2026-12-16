// Original illustrations. Deterministic seeds keep each skyline and portrait stable on refresh.
import { useId } from 'react'

function random(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
}

function Grain({ id }: { id: string }) {
  return (
    <>
      <filter id={id}>
        <feTurbulence type="fractalNoise" baseFrequency=".65" numOctaves="3" stitchTiles="stitch" />
      </filter>
      <rect
        width="100%"
        height="100%"
        opacity=".17"
        filter={`url(#${id})`}
        style={{ mixBlendMode: 'overlay' }}
      />
    </>
  )
}

export function Portrait({ id }: { id: string }) {
  const a = id === 'alice',
    b = id === 'bob'
  const hair = b ? '#492c22' : a ? '#1b3038' : '#453139'
  const shirt = a ? '#376960' : b ? '#c06628' : '#b1493c'
  return (
    <svg viewBox="0 0 60 60" width="100%" height="100%" aria-hidden>
      <rect width={60} height={60} fill={a ? '#d4e1d1' : b ? '#f6ddb3' : '#efc3a3'} />
      <g transform={b ? 'translate(60 0) scale(-1 1)' : ''}>
        {!a && !b && <path d="M10 54C15 35 4 19 19 9S47 9 46 28Q42 46 51 51Z" fill={hair} />}
        <path d="M6 62Q7 47 24 44L34 44Q49 44 50 62Z" fill={shirt} />
        <path d="M24 37L23 46Q28 52 34 46L35 38" fill="#dc9870" />
        <path d="M21 31Q13 25 16 33Q17 37 22 37C24 44 38 48 42 37L44 21Q43 11 28 12Z" fill="#ffc69a" />
        <path
          d={
            a
              ? 'M20 33C11 28 10 14 19 12Q22 4 34 9Q43 7 48 16Q51 24 41 23Q30 24 25 19L20 34'
              : 'M20 33Q13 25 17 15C19 5 41 7 44 14Q49 23 44 26L39 21L39 24L29 20L29 23L23 21Z'
          }
          fill={hair}
        />
        {a && (
          <g fill="none" stroke={hair} strokeWidth="1.5">
            <circle cx="29" cy="30" r="5" />
            <circle cx="42" cy="30" r="5" />
            <path d="M34 29H37M24 29L19 27" />
          </g>
        )}
        {b && <path d="M11 22Q17 -3 35 8Q44 11 45 20H52Q56 23 48 23L13 26Z" fill="#28503a" />}
        <g fill="#3c2d2f">
          <ellipse cx="30" cy="30" rx="1.1" ry="1.6" />
          <ellipse cx="41" cy="30" rx="1.1" ry="1.6" />
        </g>
        <path
          d="M33 37Q35 39 38 37"
          fill="none"
          stroke="#7d422e"
          strokeWidth="1.1"
          strokeLinecap="round"
        />
      </g>
    </svg>
  )
}

function Night() {
  const id = useId()
  const r = random(352)
  return (
    <svg viewBox="0 0 880 280" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <linearGradient id={id + 'sky'} x1=".4" y1="0" x2=".6" y2=".85">
          <stop stopColor="#0b1d3d" />
          <stop stopColor="#254b78" offset=".4" />
          <stop stopColor="#6e87ae" offset=".65" />
          <stop stopColor="#fd926a" offset=".92" />
          <stop stopColor="#fbcda1" offset="1" />
        </linearGradient>
        <radialGradient id={id + 'halo'}>
          <stop stopColor="#fff7d9" stopOpacity=".55" />
          <stop stopColor="#f8dce5" stopOpacity="0" offset="1" />
        </radialGradient>
        <pattern width="10" height="7" id={id + 'windows'} patternUnits="userSpaceOnUse">
          <path d="M0 0h6v3H0Z" fill="#ffe6ac" />
        </pattern>
        <pattern width="4" height="22" id={id + 'bands'} patternUnits="userSpaceOnUse">
          <path d="M0 0h4v10H0Z" fill="#0d163a" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id}sky)`} />
      {Array.from({ length: 141 }, (_, i) => (
        <circle
          key={i}
          cx={r() * 880}
          cy={r() * 153}
          r={r() * 0.95 + 0.15}
          opacity={r() * 0.6 + 0.26}
          fill="#fffcea"
        />
      ))}
      <circle cx={626} cy={67} r={84} fill={`url(#${id}halo)`} />
      <circle cx={626} cy={67} r={19} fill="#ffefd3" />
      {[0, 1, 2].map((i) => (
        <path
          key={i}
          d={`M${r() * 350 + 70} ${r() * 67}l-53 22`}
          stroke="#fff4d7"
          strokeWidth=".9"
          opacity=".6"
        />
      ))}
      {Array.from({ length: 14 }, (_, i) => (
        <path
          key={i}
          d={`M${r() * 1000 - 90} ${r() * 72 + 88}l${r() * 100 + 60} -4l-40 4l68 1l-214 2Z`}
          fill="#f8b7ab"
          opacity={r() * 0.35 + 0.15}
        />
      ))}
      <path
        d="M0 152L54 149L78 153L108 146L134 147L163 164L263 143L308 153L325 150L395 163L475 190L546 181L626 194L704 176L722 180L785 158L826 165L880 135V280H0Z"
        fill="#334760"
      />
      {[0, 1, 2].map((level) => (
        <g key={level}>
          {Array.from({ length: 68 - level * 12 }, (_, i) => {
            const w = 8 + r() * 17 + level * 10
            const x = (i * 880) / (67 - level * 12) + r() * 5 - 10
            const y = 202 + level * 30 - r() * (56 + level * 17)
            return (
              <g key={i}>
                <path d={`M${x} 280V${y}h${w}V280Z`} fill={['#293957', '#192a46', '#0b1832'][level]} />
                {r() > 0.68 && (
                  <>
                    <path d={`M${x + w * 0.6} ${y}v-9`} stroke="#162443" />
                    <circle cx={x + w * 0.6} cy={y - 9} r=".9" fill="#ff614a" />
                  </>
                )}
                <rect
                  x={x + 2}
                  y={y + 1}
                  width={w - 5}
                  height={r() * 54}
                  fill={`url(#${id}windows)`}
                  opacity={r() * 0.75 + 0.14}
                />
              </g>
            )
          })}
        </g>
      ))}
      <path
        d="M490 263V126L502 118V95L507 92V72L511 91H516V118L528 127V263M698 280V101L717 85L731 102V280"
        fill="#102446"
      />
      <path
        d="M506 121V98M492 131L509 121L523 131M716 92V208M702 105V196M730 102V187"
        stroke="#f7ab71"
        strokeWidth="2"
        fill="none"
      />
      <path d="M502 136H519V247H502M704 116H726V164H704" fill={`url(#${id}windows)`} />
      <path
        d="M368 207L389 136L396 86L400 133L422 208M383 161H410M389 136H404M396 101V49"
        stroke="#f87748"
        fill="none"
        strokeWidth="3"
      />
      <path
        d="M374 196L407 167L387 141L398 123M414 196L382 167L402 145L392 123"
        stroke="#fca867"
        fill="none"
        strokeWidth="2"
      />
      <circle cx={396} cy={50} r="2.5" fill="#ff9f7d" />
      <rect width="100%" height="100%" fill={`url(#${id}bands)`} opacity=".13" />
      <path d="M0 197L150 205L880 250V255L0 208Z M0 263L300 258L640 280H0Z" fill="#070f20" />
      {[25, 135, 245, 350, 460, 570, 660, 750, 835].map((x) => (
        <rect key={x} x={x} y={199 + x * 0.06} width="6" height="80" fill="#070f20" />
      ))}
      <g fill="#080f1e">
        <path d="M135 280L139 231C129 213 131 170 144 144L157 133L162 119Q145 92 164 80Q177 70 193 80L208 87L197 91L199 106L204 112L199 114L194 129L181 130L178 136L198 150L216 128L212 111L224 103L233 127L212 171L190 183L186 223L190 280H167L162 246L155 280Z" />
        <path d="M208 101H228V95H243V102H249V105H278V101H292V129H278V126H249V130H208Z" />
        <path
          d="M236 128V159M236 146L205 274M236 147L247 277M236 147L291 277"
          stroke="#070f21"
          strokeWidth="5"
          fill="none"
        />
      </g>
      <path
        d="M165 80Q174 72 192 79L207 86M199 91L201 106L205 112M179 136L197 149M278 102H292V128"
        fill="none"
        stroke="#ffbb91"
        strokeWidth="1.2"
      />
      <Grain id={id} />
    </svg>
  )
}

function Moss() {
  const id = useId()
  const r = random(451)
  return (
    <svg viewBox="0 0 880 280" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <radialGradient id={id + 'sun'} cx=".32" cy="0" r=".8">
          <stop stopColor="#e2eeac" />
          <stop stopColor="#88a454" offset=".45" />
          <stop stopColor="#1a4437" offset="1" />
        </radialGradient>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id}sun)`} />
      {Array.from({ length: 68 }, (_, i) => (
        <circle
          key={i}
          cx={r() * 880}
          cy={r() * 276}
          r={r() * 66}
          fill={r() > 0.45 ? '#f3f8b8' : '#123f2b'}
          opacity={r() * 0.14}
        />
      ))}
      {[1, 2, 3, 4].map((layer) => (
        <g key={layer}>
          {Array.from({ length: 72 }, (_, i) => {
            const x = r() * 880,
              y = 164 + layer * 42 + Math.cos(x * 0.014) * 34,
              height = 24 + r() * 76,
              a = r() * 50 - 25
            return (
              <g
                key={i}
                transform={`translate(${x} ${y}) rotate(${a}) scale(${height / 100})`}
                fill={['', '#d7eb77', '#88b336', '#4e862c', '#2a622c'][layer]}
              >
                <path d="M-1 0Q5 -40 0 -100Q9 -46 2 0" />
                {[1, 2, 3, 4, 5, 6].map((v) => (
                  <path
                    key={v}
                    transform={`translate(3 -${v * 14}) scale(${v % 2 ? -1 : 1} 1)`}
                    d="M0 0Q3 -27 24 -21Q13 -2 0 0"
                  />
                ))}
              </g>
            )
          })}
        </g>
      ))}
      {[
        { x: 592, y: 153, k: 1.24 },
        { x: 487, y: 182, k: 0.7 },
        { x: 656, y: 192, k: 0.52 },
      ].map(({ x, y, k }) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${k}) rotate(${x === 487 ? -12 : 6})`}>
          <path d="M-6 -24Q-17 36 -6 68H8Q-9 34 6 -24" fill="#ffecb8" />
          <path d="M-61 -19Q-5 -102 61 -19Q12 8 -61 -19" fill="#cb6934" />
          <path d="M-61 -19Q-3 -30 61 -19Q12 3 -61 -19" fill="#f7bd83" />
          <path d="M-61 -19Q-11 -103 60 -19Q17 -43 0 -38Q-25 -36 -61 -19" fill="#f09d54" />
        </g>
      ))}
      <Grain id={id} />
    </svg>
  )
}

function Ink() {
  const id = useId()
  const r = random(61)
  return (
    <svg viewBox="0 0 880 280" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <rect width="100%" height="100%" fill="#f5e4c3" />
      <circle cx="295" cy="120" r="88" fill="#d6774d" />
      {Array.from({ length: 16 }, (_, j) => (
        <g
          key={j}
          transform={`translate(${r() * 900} 334) rotate(${r() * 80 - 40}) scale(${0.53 + r()})`}
          fill={r() > 0.5 ? '#264642' : '#839576'}
        >
          <path d="M0 0Q-2 -167 52 -263Q1 -123 3 0Z" />
          {Array.from({ length: 15 }, (_, i) => (
            <g
              key={i}
              transform={`translate(${i * i * 0.22} ${-i * 16}) rotate(${i * 1.2}) scale(${1 - i / 19})`}
            >
              <path d="M0 0C-13 -24 -50 -18 -62 -57Q-29 -48 0 0M0 0C19 -21 33 -43 44 -56Q35 -16 0 0" />
            </g>
          ))}
        </g>
      ))}
      <Grain id={id} />
    </svg>
  )
}

export function Cover({ id }: { id: string }) {
  const Art = ({ 'p-night': Night, 'p-moss': Moss, 'p-ink': Ink } as Record<string, typeof Night>)[id]
  return Art ? (
    <div className="cover">
      <Art />
    </div>
  ) : null
}

export function Landscape() {
  const id = useId()
  const r = random(188)
  return (
    <svg viewBox="0 0 340 160" preserveAspectRatio="xMaxYMax slice" className="landscape" aria-hidden>
      <defs>
        <linearGradient id={id + 'light'} x2="1" y2=".68">
          <stop stopColor="#dcecdf" />
          <stop offset="1" stopColor="#f9edd0" />
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id}light)`} />
      <circle cx="276" cy="47" r="25" fill="#fffce6" />
      <path d="M176 86Q227 75 242 65Q249 62 261 67Q313 91 340 75V160H0V97Z" fill="#bacead" />
      <path d="M86 102L179 90Q188 93 223 77T291 46T340 49V160H0Z" fill="#90b395" />
      <path d="M0 102C82 72 122 97 174 76S238 87 273 79L340 115V160H0Z" fill="#719e85" />
      <path d="M340 55C266 69 223 112 154 95S36 78 0 99V160H340Z" fill="#4f876c" />
      {Array.from({ length: 51 }, (_, i) => {
        const x = r() * 148 + 196,
          y = 138 - (x - 196) * 0.5,
          h = r() * 38 + 10
        return (
          <path
            key={i}
            transform={`translate(${x} ${y}) scale(${h / 35})`}
            d="M0 -35L-5 -20H-2L-8 -10H-4L-10 2H10L4 -10H8L2 -20H5Z"
            fill={r() > 0.5 ? '#366950' : '#215c48'}
          />
        )
      })}
      <path d="M0 117Q78 100 162 128T340 71V160H0Z" fill="#28593e" />
      <path
        d="M229 35q8 1 8 6q0 -6 9 -7M207 47q5 0 6 4q0 -4 5 -6M244 26l3 3l4 -4"
        fill="none"
        stroke="#335442"
        strokeWidth="1.4"
      />
      <Grain id={id} />
    </svg>
  )
}
