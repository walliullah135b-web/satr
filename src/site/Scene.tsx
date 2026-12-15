import { useState } from 'react';

/** Two people walking past behind the speaker. Drawn once, then shown plain or covered inside the same outline. */
const WALKERS = [
  { id: 'a', at: 'translate(448 196)', body: 'M36 0c15 0 25 11 25 27 0 9-3 16-8 21 17 6 25 20 29 42l14 92c1 8-4 12-11 12l-6 0 4 92H-9l5-92h-9c-7 0-11-4-10-11l14-93c4-23 12-36 29-42-5-5-8-12-8-21C12 11 22 0 36 0z', coat: '#8d4a3c', scarf: '#d9c9a8', skin: '#b98260', bag: '#3b2f28' },
  { id: 'b', at: 'translate(622 214) scale(.9)', body: 'M34 0c14 0 24 10 24 25 0 10-4 18-10 22 18 5 26 18 29 40l8 88c1 7-3 11-9 11h-4l-2 98H44l-6-92-8 92H2l-3-98h-5c-6 0-10-4-9-11l9-88c3-22 11-35 28-40-6-4-11-12-11-22C11 10 20 0 34 0z', coat: '#4c6a86', scarf: '#2b211c', skin: '#c79572', bag: '#c9a24a' },
];

function Walker({ w }: { w: (typeof WALKERS)[number] }) {
  return (
    <g>
      <path d={w.body} fill={w.coat} />
      <path d="M-30 190h140v110H-30z" fill="#2c3440" />
      <path d="M8 18C10 4 22-4 36-4s27 10 27 28c0 16-6 26-14 32H20C12 48 6 36 8 18z" fill={w.scarf} />
      <ellipse cx="37" cy="27" rx="14" ry="17" fill={w.skin} />
      <path d="M60 60 4 160" stroke={w.bag} strokeWidth="7" />
      <rect x="-16" y="146" width="40" height="46" rx="5" fill={w.bag} />
      <path d="M40 60v124" stroke="#0003" strokeWidth="5" />
    </g>
  );
}

/** The home page's own picture: the same moment before and after, with a line to drag across it. */
export function Scene() {
  const [at, setAt] = useState(61);
  return (
    <figure className="scene">
      <div className="frame">
        <svg viewBox="0 0 900 560" role="img" aria-label="Drawing of a street interview. The person speaking is clear, and two people walking past behind are blurred exactly to their outlines." preserveAspectRatio="xMidYMid slice">
          <defs>
            <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#e9d9b4" /><stop offset="1" stopColor="#f3e8cd" /></linearGradient>
            <linearGradient id="wall" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#c9ac7c" /><stop offset="1" stopColor="#dcc398" /></linearGradient>
            <pattern id="screen" width="22" height="22" patternUnits="userSpaceOnUse"><rect width="22" height="22" fill="#3a4a3c" /><path d="M11 2l9 9-9 9-9-9z" fill="#a98a55" /><path d="M11 7l4 4-4 4-4-4z" fill="#3a4a3c" /></pattern>
            <filter id="soft" x="-30%" y="-10%" width="160%" height="120%"><feGaussianBlur stdDeviation="13" /></filter>
            {WALKERS.map((w) => <clipPath key={w.id} id={`cut-${w.id}`}><path d={w.body} /></clipPath>)}
            <clipPath id="after"><rect x={at * 9} width={900 - at * 9} height="560" /></clipPath>
            <clipPath id="before"><rect width={at * 9} height="560" /></clipPath>
          </defs>
          <rect width="900" height="560" fill="url(#sky)" />
          <path d="M0 70h900v360H0z" fill="url(#wall)" />
          <path d="M0 62h900v14H0zM0 104h900v5H0z" fill="#b4935f" />
          {[40, 260, 480, 700].map((x, i) => (
            <g key={x} transform={`translate(${x} 0)`}>
              <path d="M0 430V250c0-52 34-88 80-116 46 28 80 64 80 116v180z" fill="#b4935f" />
              <path d="M14 430V254c0-43 28-74 66-99 38 25 66 56 66 99v176z" fill={i === 1 ? '#50614f' : i === 3 ? 'url(#screen)' : '#6f7a60'} />
              {i === 0 && <path d="M14 254c0-43 28-74 66-99 38 25 66 56 66 99v20H14z" fill="url(#screen)" />}
              {i === 2 && <path d="M14 254c0-43 28-74 66-99 38 25 66 56 66 99z" fill="url(#screen)" />}
            </g>
          ))}
          <path d="M0 428h900v132H0z" fill="#cdb589" />
          <path d="M0 428h900v8H0z" fill="#a98a5a" />
          <path d="M90 436 0 520M280 436 190 560M470 436l-30 124M660 436l40 124M850 436l50 56M0 478h900" stroke="#bba172" strokeWidth="3" />
          <ellipse cx="486" cy="486" rx="66" ry="9" fill="#9a8050" opacity=".5" /><ellipse cx="654" cy="474" rx="54" ry="8" fill="#9a8050" opacity=".5" />
          <g clipPath="url(#before)">{WALKERS.map((w) => <g key={w.id} transform={w.at} clipPath={`url(#cut-${w.id})`}><Walker w={w} /></g>)}</g>
          <g clipPath="url(#after)">{WALKERS.map((w) => <g key={w.id} transform={w.at}><g clipPath={`url(#cut-${w.id})`}><path d={w.body} fill={w.coat} /><g filter="url(#soft)"><Walker w={w} /></g></g></g>)}</g>
          <g transform="translate(120 150)">
            <path d="M-34 410c0-120 12-196 70-216h92c60 20 78 96 80 216z" fill="#1f4636" />
            <path d="M58 190h48l14 30-38 60-38-60z" fill="#efe6d0" />
            <path d="M60 150h44v48c-10 14-34 14-44 0z" fill="#a5714f" />
            <path d="M36 88c0-34 18-58 46-58s46 24 46 58c0 46-18 82-46 82s-46-36-46-82z" fill="#b98260" />
            <path d="M34 104c-4-2-8 4-5 14 2 9 7 14 12 12M130 104c4-2 8 4 5 14-2 9-7 14-12 12" fill="#b98260" />
            <path d="M42 112c4 40 18 62 40 62s36-22 40-62c-6 14-14 22-22 22-6-4-30-4-36 0-8 0-16-8-22-22z" fill="#33251d" />
            <path d="M32 78C32 40 50 20 82 20s50 20 50 58c-30-12-70-12-100 0z" fill="#efe6d0" />
            <path d="M60 96h14M92 96h14" stroke="#33251d" strokeWidth="5" strokeLinecap="round" /><circle cx="68" cy="106" r="4" fill="#33251d" /><circle cx="98" cy="106" r="4" fill="#33251d" />
            <path d="M73 148c6 4 14 4 20 0" stroke="#e7c9ac" strokeWidth="4" strokeLinecap="round" fill="none" />
            <path d="M196 410c-4-60-14-104-40-138l-34 20c10 30 6 70 2 118z" fill="#193a2d" />
          </g>
          <g transform="translate(300 330) rotate(-14)"><rect x="-9" y="34" width="18" height="150" rx="8" fill="#2a2d2b" /><rect x="-17" y="-14" width="34" height="56" rx="17" fill="#3d413e" /><path d="M-17 34h34" stroke="#c99a35" strokeWidth="5" /></g>
        </svg>
        <i className="cut" style={{ left: `${at}%` }} aria-hidden="true" />
        <span className="side">Original</span><span className="side right">Covered</span>
        <input type="range" min={4} max={96} value={at} onChange={(e) => setAt(+e.target.value)} aria-label="Compare the original with the covered video" />
      </div>
      <figcaption>
        {[['Speaker', 0, 100, false], ['Person 2', 18, 64, true], ['Person 3', 42, 50, true]].map(([name, left, width, covered]) => (
          <div key={String(name)}><span>{name}</span><i><b className={covered ? 'covered' : ''} style={{ left: `${left}%`, width: `${width}%` }} /></i><em>{covered ? 'Covered' : 'Shown'}</em></div>
        ))}
      </figcaption>
    </figure>
  );
}
