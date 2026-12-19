// The same folded wing appears on the masthead and cup sleeve.
export function Wing() {
  return (
    <svg viewBox="0 0 42 38" fill="none" aria-hidden="true">
      <path d="M1 7.4 19 11 40 2 28.5 24.8 17 27Z" fill="#68F3DA" />
      <path d="m1 7.4 18 3.6L40 2 12 18Z" fill="#DBFFF7" />
      <path d="M12 18 40 2 18 22.4 17 27Z" fill="#108FB4" />
      <path d="M18 22.4 40 2 28.5 24.8Z" fill="#36D6C8" />
      <path d="M17 27 18 22.4 24.2 23.8Z" fill="#079891" />
      <path
        d="M4 34C18 34 27 31 35 26"
        stroke="#68F3DA"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function CoffeeArt() {
  return (
    <svg className="cup" viewBox="0 0 156 160" aria-hidden="true">
      <defs>
        <linearGradient id="porcelain">
          <stop stopColor="#b6c6d5" />
          <stop offset=".2" stopColor="#fff" />
          <stop offset=".54" stopColor="#fff6dc" />
          <stop offset=".86" stopColor="#e2cfa8" />
          <stop offset="1" stopColor="#967d62" />
        </linearGradient>
        <linearGradient id="band">
          <stop stopColor="#117f83" />
          <stop offset=".28" stopColor="#35e6bf" />
          <stop offset=".65" stopColor="#21c8ac" />
          <stop offset="1" stopColor="#095563" />
        </linearGradient>
        <linearGradient id="lid">
          <stop stopColor="#678892" />
          <stop offset=".27" stopColor="#27414e" />
          <stop offset=".64" stopColor="#182e3e" />
          <stop offset="1" stopColor="#071626" />
        </linearGradient>
        <linearGradient id="steam" x2="0" y2="1">
          <stop stopColor="#fff8d5" stopOpacity="0" />
          <stop offset="1" stopColor="#fff0ce" stopOpacity=".8" />
        </linearGradient>
        <radialGradient id="cup-light">
          <stop stopColor="#11dbcb" stopOpacity=".21" />
          <stop offset="1" stopColor="#16a5bb" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="80" cy="80" r="78" fill="url(#cup-light)" />
      <g transform="rotate(12 82 86)">
        <path
          d="M83 30C62 14 85 16 78 2M94 31Q87 22 96 15"
          fill="none"
          stroke="url(#steam)"
          strokeWidth="3.8"
          strokeLinecap="round"
        />
        <path d="M39 50L53 133Q82 147 111 133L125 50Z" fill="url(#porcelain)" />
        <path
          d="M39 50Q81 64 125 49L121 64Q81 75 41 61"
          fill="#563c1b"
          opacity=".24"
        />
        <path
          d="M46 74Q80 84 119 73L114 116Q83 130 50 115Z"
          fill="#01605c"
          opacity=".5"
        />
        <path
          d="M40 69Q79 82 124 69L116 112Q84 126 48 112Z"
          fill="url(#band)"
        />
        <path
          d="M40 69Q79 82 124 69"
          stroke="#a7ffea"
          strokeWidth="1.4"
          fill="none"
          opacity=".7"
        />
        <g transform="translate(64 84) scale(.9)">
          <path
            d="m0 5 17 4 21-7-10 21-10-3-4 4-4-9 24-12-23 11Z"
            fill="#093345"
          />
          <path
            d="M4 29Q19 31 33 25"
            stroke="#093345"
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
        <path d="M38 49L42 38Q76 24 122 37L126 50Z" fill="url(#lid)" />
        <ellipse cx="82" cy="37" rx="40" ry="8" fill="#4d6876" />
        <ellipse cx="82" cy="37" rx="36" ry="6" fill="#163649" />
        <ellipse cx="79" cy="37" rx="28" ry="4" fill="#365365" />
        <path
          d="M33 49Q84 63 131 48L133 56C123 69 47 67 31 56Z"
          fill="url(#lid)"
        />
        <path
          d="M33 49Q82 63 131 48M42 38Q74 50 122 37"
          fill="none"
          stroke="#acc4cc"
          strokeWidth="1.5"
        />
        <path
          d="M56 134Q82 143 106 134"
          stroke="#fff4d5"
          strokeWidth="1.8"
          fill="none"
        />
      </g>
      <path
        d="M24 95C-30 141 126 104 143 74Q150 62 132 63"
        stroke="#ffe4a0"
        strokeWidth="1.35"
        fill="none"
        strokeDasharray="4 4"
        opacity=".75"
      />
      <path
        d="m143 55-2 9 4 7-3 1-5-6-6 2-1 4-2 1-1-6-4-4 2-1 5 2 5-3 1-7Z"
        fill="#ffcf79"
        transform="rotate(-26 134 64)"
      />
      <path
        d="M22 36q1 7 7 8-6 0-7 7-1-7-7-7 6-1 7-8M128 111q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7"
        fill="#ffe091"
      />
    </svg>
  );
}
