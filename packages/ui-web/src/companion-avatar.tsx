import type { CompanionAvatarCharacter, CompanionAvatarId } from "@livingbot/core";
import { avatarIdentitySeed } from "@livingbot/core";
import type { CSSProperties, ReactNode } from "react";
import { memo } from "react";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { cn } from "./lib/utils.js";
import "./companion-avatar.css";

/**
 * The default avatar artwork: sixteen little animals drawn inline as SVG.
 * Idle is calm (breathe, blink, a slow tail); a working turn shows think dots;
 * pointing at one lets it celebrate in its own way (see companion-avatar.css).
 */

function Think({ dx = 0, dy = 0 }: { dx?: number; dy?: number }) {
  return (
    <g
      className="lbc-think"
      fill="#fff"
      stroke="#E3D6C2"
      strokeWidth="2"
      transform={`translate(${dx} ${dy})`}
    >
      <circle cx="160" cy="68" r="4.4" />
      <circle cx="173" cy="54" r="6.2" />
      <circle cx="168" cy="38" r="8.4" />
    </g>
  );
}

function Sparkle({
  x,
  y,
  className,
  fill,
  scale = 1,
}: {
  x: number;
  y: number;
  className: string;
  fill: string;
  scale?: number;
}) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path
        className={cn("lbc-fx lbc-accent", className)}
        d="M0 -8 Q1.6 -1.6 8 0 Q1.6 1.6 0 8 Q-1.6 1.6 -8 0 Q-1.6 -1.6 0 -8 Z"
        fill={fill}
      />
    </g>
  );
}

function Heart({
  x,
  y,
  className,
  scale = 1,
}: {
  x: number;
  y: number;
  className: string;
  scale?: number;
}) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path
        className={cn("lbc-fx lbc-accent", className)}
        d="M0 5 C0 -2 -10 -4 -11 3 C-12 9 -4 13 0 17 C4 13 12 9 11 3 C10 -4 0 -2 0 5 Z"
        fill="#F28FA8"
      />
    </g>
  );
}

function Snowflake({
  x,
  y,
  className,
  fill = "#BFD7F0",
}: {
  x: number;
  y: number;
  className: string;
  fill?: string;
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path
        className={cn("lbc-fx lbc-accent", className)}
        d="M0 -7 L1.8 -1.8 L7 0 L1.8 1.8 L0 7 L-1.8 1.8 L-7 0 L-1.8 -1.8 Z"
        fill={fill}
      />
    </g>
  );
}

function CatArt() {
  return (
    <g className="lbc-body">
      {/* fluffy tail curling up on the right */}
      <path
        className="lbc-tail"
        d="M150 196 C188 198 204 172 192 150 C186 138 170 138 164 150"
        fill="none"
        stroke="#7A6154"
        strokeWidth="21"
        strokeLinecap="round"
      />
      <g fill="#7A6154">
        <circle cx="193" cy="186" r="7.5" />
        <circle cx="199" cy="169" r="7.5" />
        <circle cx="190" cy="153" r="7" />
      </g>
      {/* ears */}
      <g className="lbc-ears" transform="translate(0 5)">
        <path d="M60 86 C50 60 44 24 54 12 C64 2 88 18 98 40 Z" fill="#7A6154" />
        <path d="M64 62 C58 44 56 26 62 18 C70 12 82 22 88 36 Z" fill="#E9B4B6" />
        <path d="M160 86 C170 60 176 24 166 12 C156 2 132 18 122 40 Z" fill="#7A6154" />
        <path d="M156 62 C162 44 164 26 158 18 C150 12 138 22 132 36 Z" fill="#E9B4B6" />
      </g>
      {/* body */}
      <path
        d="M110 98 C146 98 168 122 172 154 C176 186 152 208 110 208 C68 208 44 186 48 154 C52 122 74 98 110 98 Z"
        fill="#FFF4E8"
      />
      {/* chest ruff */}
      <path
        d="M74 130 C80 148 98 146 110 134 C122 146 140 148 146 130 C156 152 140 174 110 174 C80 174 64 152 74 130 Z"
        fill="#FFFFFF"
      />
      {/* collar and bell */}
      <path
        d="M72 138 Q110 160 148 138"
        fill="none"
        stroke="#A3CBEF"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <circle cx="110" cy="154" r="8.6" fill="#F3C653" />
      <circle cx="107" cy="151" r="2.2" fill="#FFF2C0" />
      <path
        d="M105 156 h10 M110 154 v6"
        stroke="#C99A2E"
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />
      {/* paws */}
      <ellipse cx="86" cy="200" rx="17" ry="11" fill="#FFF8F0" />
      <ellipse cx="134" cy="200" rx="17" ry="11" fill="#FFF8F0" />
      <path
        d="M80 197 v6 M86 197 v7 M92 197 v6 M128 197 v6 M134 197 v7 M140 197 v6"
        stroke="#E4D2C0"
        strokeWidth="1.8"
        strokeLinecap="round"
        fill="none"
      />
      {/* yarn ball */}
      <circle cx="46" cy="192" r="21" fill="#A8CBE6" />
      <g fill="none" stroke="#7FA9D0" strokeWidth="2" strokeLinecap="round">
        <path d="M27 186 C36 178 52 179 63 189" />
        <path d="M29 199 C39 193 54 194 64 199" />
        <path d="M40 174 C45 184 45 201 40 211" />
      </g>
      {/* head */}
      <circle cx="110" cy="90" r="48" fill="#FFFBF5" />
      {/* seal point patches leave a white blaze down the face */}
      <path
        d="M63.6 77.6 A48 48 0 0 1 89.7 46.5 C96 56 100 70 102 90 C103 102 98 110 88 114 C74 114 62 100 63.6 77.6 Z"
        fill="#7A6154"
      />
      <path
        d="M156.4 77.6 A48 48 0 0 0 130.3 46.5 C124 56 120 70 118 90 C117 102 122 110 132 114 C146 114 158 100 156.4 77.6 Z"
        fill="#7A6154"
      />
      <ellipse
        className="lbc-accent"
        cx="86"
        cy="124"
        rx="9"
        ry="5.5"
        fill="#F7A8A0"
        opacity=".55"
      />
      <ellipse
        className="lbc-accent"
        cx="134"
        cy="124"
        rx="9"
        ry="5.5"
        fill="#F7A8A0"
        opacity=".55"
      />
      <g stroke="#D8C3B0" strokeWidth="2.2" strokeLinecap="round" fill="none" opacity=".95">
        <path d="M62 102 L30 96" />
        <path d="M62 111 L30 114" />
        <path d="M158 102 L190 96" />
        <path d="M158 111 L190 114" />
      </g>
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="80" cy="88" r="11.5" fill="#7FB9EA" />
            <ellipse cx="80" cy="88" rx="5.4" ry="8.4" fill="#1F2A38" />
            <circle cx="76.6" cy="83.4" r="3" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="140" cy="88" r="11.5" fill="#7FB9EA" />
            <ellipse cx="140" cy="88" rx="5.4" ry="8.4" fill="#1F2A38" />
            <circle cx="136.6" cy="83.4" r="3" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#FFF6EA"
        strokeWidth="3.6"
        strokeLinecap="round"
      >
        <path d="M71 90 q9 -10 18 0" />
        <path d="M131 90 q9 -10 18 0" />
      </g>
      <path d="M104 105 Q110 101 116 105 Q113 111 110 112 Q107 111 104 105 Z" fill="#E79AA2" />
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#5A4438"
        strokeWidth="2.4"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M110 113 q-5 5 -9 1 M110 113 q5 5 9 1" />
        <path
          className="lbc-m lbc-m-big"
          d="M100 111 Q110 128 120 111 Z"
          fill="#7C403A"
          stroke="none"
        />
      </g>
      <text
        className="lbc-fx lbc-fx-meow"
        x="12"
        y="122"
        fontSize="15"
        fontWeight="700"
        fill="#7A6154"
        fontFamily="inherit"
      >
        喵~
      </text>
      <Think dx={28} dy={-30} />
    </g>
  );
}

function CapybaraArt() {
  return (
    <>
      <g className="lbc-ripple" fill="none" stroke="#8FBCC2" strokeWidth="2.6">
        <ellipse cx="110" cy="198" rx="46" ry="10" />
        <ellipse cx="110" cy="198" rx="46" ry="10" />
      </g>
      <g className="lbc-body">
        <ellipse cx="86" cy="197" rx="14" ry="8" fill="#8E6644" />
        <ellipse cx="134" cy="197" rx="14" ry="8" fill="#8E6644" />
        <g className="lbc-ears">
          <ellipse cx="72" cy="72" rx="11" ry="10" fill="#9C734C" />
          <ellipse cx="148" cy="72" rx="11" ry="10" fill="#9C734C" />
          <ellipse cx="72" cy="73" rx="5.5" ry="5" fill="#C79B76" />
          <ellipse cx="148" cy="73" rx="5.5" ry="5" fill="#C79B76" />
        </g>
        <path
          d="M110 58 C158 58 174 98 174 138 C174 178 148 198 110 198 C72 198 46 178 46 138 C46 98 62 58 110 58 Z"
          fill="#C09368"
        />
        <ellipse cx="92" cy="86" rx="24" ry="12" fill="#D2A97E" opacity=".55" />
        <ellipse cx="110" cy="152" rx="36" ry="27" fill="#DCB88F" />
        <ellipse cx="101" cy="144" rx="3" ry="2.4" fill="#6E4D32" />
        <ellipse cx="119" cy="144" rx="3" ry="2.4" fill="#6E4D32" />
        <g className="lbc-yuzu">
          <circle cx="110" cy="46" r="16" fill="#F7B649" />
          <circle cx="104" cy="40" r="4" fill="#FFDB8A" opacity=".8" />
          <path d="M110 30 q1 -7 8 -9 q-1 7 -7 9 z" fill="#7FA85A" />
          <path d="M110 31 q-1 -6 -8 -7 q1 6 7 8 z" fill="#6C9550" />
        </g>
        <ellipse
          className="lbc-accent"
          cx="76"
          cy="128"
          rx="10"
          ry="6"
          fill="#F2A48F"
          opacity=".5"
        />
        <ellipse
          className="lbc-accent"
          cx="144"
          cy="128"
          rx="10"
          ry="6"
          fill="#F2A48F"
          opacity=".5"
        />
        <g className="lbc-eyes-open">
          <g className="lbc-eye-open">
            <g className="lbc-pupil">
              <circle cx="88" cy="112" r="5.4" fill="#3B2F29" />
              <circle cx="86.4" cy="110.4" r="1.8" fill="#fff" />
            </g>
          </g>
          <g className="lbc-eye-open">
            <g className="lbc-pupil">
              <circle cx="132" cy="112" r="5.4" fill="#3B2F29" />
              <circle cx="130.4" cy="110.4" r="1.8" fill="#fff" />
            </g>
          </g>
        </g>
        <g
          className="lbc-eyes-happy"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="3.2"
          strokeLinecap="round"
        >
          <path d="M81 115 q7 -8 14 0" />
          <path d="M125 115 q7 -8 14 0" />
        </g>
        <g
          className="lbc-mouths"
          fill="none"
          stroke="#5E4530"
          strokeWidth="3"
          strokeLinecap="round"
        >
          <path className="lbc-m lbc-m-smile" d="M102 162 Q110 168 118 162" />
          <path className="lbc-m lbc-m-big" d="M102 162 Q110 168 118 162" />
        </g>
        <Think />
      </g>
    </>
  );
}

function OwlArt() {
  return (
    <>
      <g className="lbc-body">
        <g stroke="#F0A233" strokeWidth="4.5" strokeLinecap="round" fill="none">
          <path d="M92 198 l-6 7 M92 198 l0 8 M92 198 l6 7" />
          <path d="M128 198 l-6 7 M128 198 l0 8 M128 198 l6 7" />
        </g>
        <g className="lbc-ears">
          <path d="M64 60 C54 44 52 32 57 24 C69 30 83 42 91 58 Z" fill="#B27E52" />
          <path d="M156 60 C166 44 168 32 163 24 C151 30 137 42 129 58 Z" fill="#B27E52" />
        </g>
        <path
          className="lbc-wing lbc-wing-l"
          d="M52 124 C42 142 40 168 50 186 C56 196 68 198 78 192 C72 174 64 148 62 124 Z"
          fill="#93633C"
        />
        <path
          className="lbc-wing lbc-wing-r"
          d="M168 124 C178 142 180 168 170 186 C164 196 152 198 142 192 C148 174 156 148 158 124 Z"
          fill="#93633C"
        />
        <path
          d="M110 44 C154 44 174 84 176 124 C178 166 152 200 110 200 C68 200 42 166 44 124 C46 84 66 44 110 44 Z"
          fill="#B27E52"
        />
        <ellipse cx="110" cy="170" rx="33" ry="29" fill="#F8EEDD" />
        <g fill="none" stroke="#D9BE96" strokeWidth="3" strokeLinecap="round">
          <path d="M93 160 l6 6 l6 -6 M110 160 l6 6 l6 -6" />
          <path d="M86 172 l6 6 l6 -6 M103 172 l6 6 l6 -6 M120 172 l6 6 l6 -6" />
          <path d="M93 184 l6 6 l6 -6 M110 184 l6 6 l6 -6" />
        </g>
        <path
          d="M110 72 C102 60 86 54 72 58 C52 64 42 86 46 110 C50 136 74 152 110 152 C146 152 170 136 174 110 C178 86 168 64 148 58 C134 54 118 60 110 72 Z"
          fill="#F8EEDD"
        />
        <ellipse
          className="lbc-accent"
          cx="62"
          cy="126"
          rx="8"
          ry="4.2"
          transform="rotate(-10 62 126)"
          fill="#F4A392"
          opacity=".5"
        />
        <ellipse
          className="lbc-accent"
          cx="158"
          cy="126"
          rx="8"
          ry="4.2"
          transform="rotate(10 158 126)"
          fill="#F4A392"
          opacity=".5"
        />
        <path
          d="M110 118 C115 118 118 122 117 126 C116 131 113 137 110 141 C107 137 104 131 103 126 C102 122 105 118 110 118 Z"
          fill="#F0A233"
        />
        <path
          d="M110 122 C112 122 113 124 113 126 C112 130 111 134 110 137 Z"
          fill="#D9862A"
          opacity=".45"
        />
        <g className="lbc-eyes-open">
          <g className="lbc-eye-open">
            <circle cx="84" cy="104" r="15" fill="#F6B63F" />
            <g className="lbc-pupil">
              <circle cx="84" cy="104" r="10.6" fill="#33272D" />
              <circle cx="80.2" cy="99.6" r="3.3" fill="#fff" />
            </g>
          </g>
          <g className="lbc-eye-open">
            <circle cx="136" cy="104" r="15" fill="#F6B63F" />
            <g className="lbc-pupil">
              <circle cx="136" cy="104" r="10.6" fill="#33272D" />
              <circle cx="132.2" cy="99.6" r="3.3" fill="#fff" />
            </g>
          </g>
        </g>
        <g
          className="lbc-eyes-happy"
          fill="none"
          stroke="#33272D"
          strokeWidth="3.6"
          strokeLinecap="round"
        >
          <path d="M72 106 q12 -11 24 0" />
          <path d="M124 106 q12 -11 24 0" />
        </g>
        <g className="lbc-owl-glasses">
          <circle cx="84" cy="104" r="21.5" fill="#FFFDF7" opacity=".22" />
          <circle cx="136" cy="104" r="21.5" fill="#FFFDF7" opacity=".22" />
          <g fill="none" stroke="#C08B2C" strokeWidth="3.2" strokeLinecap="round">
            <circle cx="84" cy="104" r="21.5" />
            <circle cx="136" cy="104" r="21.5" />
            <path d="M105.5 106 Q110 100.5 114.5 106" />
            <path d="M63 99 C56 97 50 97 45 99" />
            <path d="M157 99 C164 97 170 97 175 99" />
          </g>
          <g fill="none" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" opacity=".7">
            <path d="M72 96 C74 90 79 86 85 85" />
            <path d="M124 96 C126 90 131 86 137 85" />
          </g>
        </g>
        <g transform="translate(180 44)">
          <g className="lbc-fx lbc-fx-note" fill="#E07A4F">
            <ellipse cx="0" cy="0" rx="5.2" ry="3.8" transform="rotate(-18 0 0)" />
            <path
              d="M4 -2 V-24 L16 -28 V-6"
              fill="none"
              stroke="#E07A4F"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <ellipse cx="12" cy="-6" rx="5.2" ry="3.8" transform="rotate(-18 12 -6)" />
          </g>
        </g>
        <Sparkle x={162} y={36} className="lbc-fx-spark" fill="#F7B267" />
        <Sparkle
          x={196}
          y={78}
          className="lbc-fx-spark lbc-fx-spark-2"
          fill="#F2A83B"
          scale={0.72}
        />
        <Think />
      </g>
    </>
  );
}

function PelicanArt() {
  return (
    <>
      <g className="lbc-body">
        <g stroke="#EC9D30" strokeWidth="5" strokeLinecap="round" fill="none">
          <path d="M84 196 l-2 6 M92 197 l0 6 M100 196 l2 6" />
          <path d="M114 196 l-2 6 M122 197 l0 6 M130 196 l2 6" />
        </g>
        <g className="lbc-ears">
          <path
            d="M88 44 q-6 -12 2 -18 M98 42 q-1 -12 7 -17"
            stroke="#DCCFB7"
            strokeWidth="4.5"
            fill="none"
            strokeLinecap="round"
          />
        </g>
        <path
          d="M104 56 C144 56 162 100 160 144 C158 180 136 198 104 198 C72 198 50 180 48 144 C46 100 64 56 104 56 Z"
          fill="#F8F1E2"
        />
        <circle cx="100" cy="86" r="34" fill="#FFFBF2" />
        <g className="lbc-wing">
          <path
            d="M62 128 C48 128 38 142 42 158 C46 174 66 184 84 180 C74 168 68 148 62 128 Z"
            fill="#E8DCC7"
          />
          <path
            d="M52 150 q10 14 24 18"
            stroke="#D2C2A6"
            strokeWidth="2.6"
            fill="none"
            strokeLinecap="round"
          />
        </g>
        <path d="M74 116 Q98 130 124 116 L120 128 Q98 138 78 128 Z" fill="#6D9DC0" />
        <path d="M104 132 l-6 20 l10 -6 l7 7 l-3 -21 z" fill="#5C8AAE" />
        <g className="lbc-beak">
          <path d="M122 84 C146 78 184 84 202 96 C184 100 150 100 122 100 Z" fill="#F09B31" />
          <path
            d="M122 84 C140 81 162 82 180 87"
            stroke="#FFC16A"
            strokeWidth="2.4"
            fill="none"
            opacity=".9"
          />
          <path
            className="lbc-pouch"
            d="M126 100 C150 104 184 102 199 98 C192 126 172 144 146 138 C130 134 122 118 126 100 Z"
            fill="#F5BB66"
          />
          <path
            d="M136 108 C148 122 168 128 186 120"
            stroke="#E3A651"
            strokeWidth="2.4"
            fill="none"
            opacity=".85"
            strokeLinecap="round"
          />
        </g>
        <g className="lbc-eyes-open">
          <g className="lbc-eye-open">
            <g className="lbc-pupil">
              <circle cx="112" cy="82" r="6" fill="#3B2F29" />
              <circle cx="110" cy="79.6" r="2" fill="#fff" />
            </g>
          </g>
        </g>
        <g
          className="lbc-eyes-happy"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="3.2"
          strokeLinecap="round"
        >
          <path d="M104 86 q8 -8 16 0" />
        </g>
        <ellipse
          className="lbc-accent"
          cx="88"
          cy="104"
          rx="9"
          ry="5"
          fill="#EE9781"
          opacity=".55"
        />
        <g transform="translate(154 46)">
          <g className="lbc-fx lbc-fx-fish">
            <path d="M0 0 C6 -7 17 -7 23 0 C17 7 6 7 0 0 Z" fill="#72A7CF" />
            <path d="M1 0 L-8 -6 L-6 0 L-8 6 Z" fill="#5E93BC" />
            <circle cx="17" cy="-1.6" r="1.8" fill="#264653" />
          </g>
        </g>
        <Think />
      </g>
    </>
  );
}

function PandaArt() {
  return (
    <g className="lbc-body">
      <ellipse cx="84" cy="190" rx="19" ry="11" fill="#3E3A3C" />
      <ellipse cx="136" cy="190" rx="19" ry="11" fill="#3E3A3C" />
      <g className="lbc-ears">
        <circle cx="70" cy="60" r="19" fill="#3E3A3C" />
        <circle cx="150" cy="60" r="19" fill="#3E3A3C" />
        <circle cx="70" cy="60" r="9" fill="#5C5356" />
        <circle cx="150" cy="60" r="9" fill="#5C5356" />
      </g>
      <path
        d="M110 116 C146 116 164 148 162 168 C160 186 140 197 110 197 C80 197 60 186 58 168 C56 148 74 116 110 116 Z"
        fill="#FBF5EA"
      />
      <ellipse cx="110" cy="168" rx="34" ry="22" fill="#FFFDF8" opacity=".85" />
      <circle cx="110" cy="100" r="47" fill="#FFFDF8" />
      <ellipse cx="88" cy="104" rx="17" ry="20" transform="rotate(-18 88 104)" fill="#3E3A3C" />
      <ellipse cx="132" cy="104" rx="17" ry="20" transform="rotate(18 132 104)" fill="#3E3A3C" />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="90" cy="106" r="7.6" fill="#FFFFFF" />
            <circle cx="91" cy="106" r="4.6" fill="#2B2426" />
            <circle cx="92.6" cy="104.2" r="1.6" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="130" cy="106" r="7.6" fill="#FFFFFF" />
            <circle cx="129" cy="106" r="4.6" fill="#2B2426" />
            <circle cx="130.6" cy="104.2" r="1.6" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="3.4"
        strokeLinecap="round"
      >
        <path d="M83 108 q7 -9 14 0" />
        <path d="M123 108 q7 -9 14 0" />
      </g>
      <ellipse className="lbc-accent" cx="74" cy="130" rx="10" ry="6" fill="#F5A9A0" opacity=".5" />
      <ellipse
        className="lbc-accent"
        cx="146"
        cy="130"
        rx="10"
        ry="6"
        fill="#F5A9A0"
        opacity=".5"
      />
      <path d="M104 122 Q110 119 116 122 Q113 127 110 127.5 Q107 127 104 122 Z" fill="#3E3A3C" />
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#4A3A32"
        strokeWidth="2.8"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M101 132 Q105 136 110 132 Q115 136 119 132" />
        <path
          className="lbc-m lbc-m-big"
          d="M99 131 Q110 150 121 131 Z"
          fill="#7C403A"
          stroke="none"
        />
      </g>
      <g className="lbc-bamboo">
        <path
          d="M156 178 C164 142 166 108 160 80"
          stroke="#7FA85A"
          strokeWidth="7"
          fill="none"
          strokeLinecap="round"
        />
        <path d="M160 94 q-16 -10 -20 -24 q16 4 22 18 z" fill="#8DBB66" />
        <path d="M160 86 q12 -16 26 -18 q-6 16 -22 22 z" fill="#75A557" />
      </g>
      <path d="M54 140 C42 148 40 164 52 172 C60 176 70 168 72 158 Z" fill="#3E3A3C" />
      <path d="M148 150 C158 152 162 162 154 170 C148 174 140 168 140 158 Z" fill="#3E3A3C" />
      <Sparkle x={50} y={92} className="lbc-fx-spark" fill="#F7B267" scale={0.8} />
      <Sparkle x={175} y={58} className="lbc-fx-spark lbc-fx-spark-2" fill="#8DBB66" scale={0.75} />
      <Think />
    </g>
  );
}

function ShibaArt() {
  return (
    <g className="lbc-body">
      <path
        className="lbc-tail"
        d="M150 158 C176 154 192 134 184 114 C178 100 160 100 158 114 C157 124 168 126 172 118"
        fill="none"
        stroke="#E7B06C"
        strokeWidth="14"
        strokeLinecap="round"
      />
      <g className="lbc-ears">
        <path d="M74 80 L60 30 Q58 20 70 24 L106 50 Z" fill="#E7B06C" />
        <path d="M146 80 L160 30 Q162 20 150 24 L114 50 Z" fill="#E7B06C" />
        <path d="M78 64 L72 40 L94 52 Z" fill="#FFF0DC" />
        <path d="M142 64 L148 40 L126 52 Z" fill="#FFF0DC" />
      </g>
      <path
        d="M110 52 C158 52 176 100 176 140 C176 178 150 198 110 198 C70 198 44 178 44 140 C44 100 62 52 110 52 Z"
        fill="#EDBA77"
      />
      <path
        d="M70 128 C82 110 138 110 150 128 C158 148 142 172 110 176 C78 172 62 148 70 128 Z"
        fill="#FFF6E6"
      />
      <path
        d="M66 122 C80 114 94 130 110 134 C126 130 140 114 154 122 C154 132 140 140 110 142 C80 140 66 132 66 122 Z"
        fill="#FFF6E6"
      />
      <ellipse cx="92" cy="86" rx="7" ry="4.6" fill="#FFF2DA" opacity=".95" />
      <ellipse cx="128" cy="86" rx="7" ry="4.6" fill="#FFF2DA" opacity=".95" />
      <ellipse
        className="lbc-accent"
        cx="72"
        cy="132"
        rx="9"
        ry="5.4"
        fill="#F4A392"
        opacity=".5"
      />
      <ellipse
        className="lbc-accent"
        cx="148"
        cy="132"
        rx="9"
        ry="5.4"
        fill="#F4A392"
        opacity=".5"
      />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="86" cy="112" r="6.2" fill="#3B2F29" />
            <circle cx="84" cy="109.6" r="2" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="134" cy="112" r="6.2" fill="#3B2F29" />
            <circle cx="132" cy="109.6" r="2" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#3B2F29"
        strokeWidth="3.5"
        strokeLinecap="round"
      >
        <path d="M78 114 q8 -9 16 0" />
        <path d="M126 114 q8 -9 16 0" />
      </g>
      <path
        d="M105 121 Q110 118 115 121 Q112.5 126.5 110 126.5 Q107.5 126.5 105 121 Z"
        fill="#4A3A32"
      />
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#4A3A32"
        strokeWidth="2.8"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M102 132 Q106 136 110 132 Q114 136 118 132" />
        <g className="lbc-m lbc-m-big">
          <path d="M100 131 Q110 150 120 131 Z" fill="#7C403A" stroke="none" />
          <ellipse cx="110" cy="139" rx="4.4" ry="3" fill="#F08C8C" />
        </g>
      </g>
      <path d="M86 146 Q110 160 134 146 L110 172 Z" fill="#E07A4F" />
      <circle cx="110" cy="152" r="4.2" fill="#C9653C" />
      <ellipse cx="86" cy="196" rx="13" ry="7.6" fill="#E4AC68" />
      <ellipse cx="134" cy="196" rx="13" ry="7.6" fill="#E4AC68" />
      <Sparkle x={172} y={58} className="lbc-fx-spark" fill="#F6B24A" scale={0.85} />
      <Sparkle x={50} y={80} className="lbc-fx-spark lbc-fx-spark-2" fill="#F6B24A" scale={0.7} />
      <text
        className="lbc-fx lbc-fx-woof"
        x="144"
        y="64"
        fontSize="16"
        fontWeight="700"
        fill="#D9714A"
        fontFamily="inherit"
      >
        汪!
      </text>
      <Think />
    </g>
  );
}

function RabbitArt() {
  return (
    <g className="lbc-body">
      <path d="M32 148 L4 106 L50 94 L86 144 Z" fill="#C08F55" />
      <path d="M188 148 L216 106 L170 94 L134 144 Z" fill="#C08F55" />
      <g className="lbc-bunny">
        <g className="lbc-ears">
          <g className="lbc-ear-l">
            <path d="M70 88 C56 54 54 24 66 12 C80 1 94 26 100 76 Z" fill="#FFFDFB" />
            <path d="M76 78 C68 52 66 32 74 22 C82 16 88 38 90 72 Z" fill="#F8CFD8" />
          </g>
          <g className="lbc-ear-r">
            <path
              d="M124 84 C126 50 134 22 150 12 C164 3 182 12 186 26 C176 22 164 24 156 34 C148 46 146 66 144 80 Z"
              fill="#FFFDFB"
            />
            <path
              d="M134 74 C136 48 142 30 152 24 C160 20 168 22 174 28 C160 28 150 38 146 56 C144 68 142 74 140 78 Z"
              fill="#F8CFD8"
            />
          </g>
        </g>
        <circle cx="110" cy="112" r="50" fill="#FFFDFB" />
        <path
          d="M62 138 C70 158 88 168 110 168 C132 168 150 158 158 138 C152 162 134 174 110 174 C86 174 68 162 62 138 Z"
          fill="#F1E6DB"
        />
        <ellipse
          className="lbc-accent"
          cx="74"
          cy="128"
          rx="10"
          ry="6"
          fill="#F9B7C0"
          opacity=".6"
        />
        <ellipse
          className="lbc-accent"
          cx="146"
          cy="128"
          rx="10"
          ry="6"
          fill="#F9B7C0"
          opacity=".6"
        />
        <g className="lbc-eyes-open">
          <g className="lbc-eye-open">
            <g className="lbc-pupil">
              <circle cx="90" cy="114" r="6.4" fill="#3B2F29" />
              <circle cx="88" cy="111.4" r="2.1" fill="#fff" />
            </g>
          </g>
          <g className="lbc-eye-open">
            <g className="lbc-pupil">
              <circle cx="130" cy="114" r="6.4" fill="#3B2F29" />
              <circle cx="128" cy="111.4" r="2.1" fill="#fff" />
            </g>
          </g>
        </g>
        <g
          className="lbc-eyes-happy"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="3.5"
          strokeLinecap="round"
        >
          <path d="M82 116 q8 -9 16 0" />
          <path d="M122 116 q8 -9 16 0" />
        </g>
        <path d="M106 126 Q110 124 114 126 Q112 131 110 131 Q108 131 106 126 Z" fill="#EC8F9B" />
        <g
          className="lbc-mouths"
          fill="none"
          stroke="#4A3A32"
          strokeWidth="2.8"
          strokeLinecap="round"
        >
          <path className="lbc-m lbc-m-smile" d="M102 134 Q106 138 110 134 Q114 138 118 134" />
          <path
            className="lbc-m lbc-m-big"
            d="M100 133 Q110 150 120 133 Z"
            fill="#7C403A"
            stroke="none"
          />
        </g>
        <rect
          className="lbc-m lbc-m-big"
          x="106"
          y="136"
          width="8"
          height="7"
          rx="2"
          fill="#FFFDF8"
        />
      </g>
      <rect x="28" y="146" width="164" height="62" rx="7" fill="#D9A86C" />
      <rect x="28" y="146" width="164" height="11" rx="5.5" fill="#E6B983" />
      <rect x="38" y="146" width="13" height="62" fill="#C89455" opacity=".45" />
      <rect x="169" y="146" width="13" height="62" fill="#C89455" opacity=".45" />
      <rect
        x="146"
        y="172"
        width="34"
        height="24"
        rx="4"
        fill="#FFF8EC"
        transform="rotate(-6 163 184)"
      />
      <path
        d="M154 184 h18 M154 190 h12"
        stroke="#C9A983"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
      <ellipse cx="86" cy="148" rx="15" ry="10" fill="#FFFDFB" />
      <ellipse cx="136" cy="148" rx="15" ry="10" fill="#FFFDFB" />
      <path
        d="M81 146 v6 M86 146 v7 M91 146 v6 M131 146 v6 M136 146 v7 M141 146 v6"
        stroke="#E8DCD0"
        strokeWidth="1.8"
        strokeLinecap="round"
        fill="none"
      />
      <Heart x={22} y={56} className="lbc-fx-heart" scale={0.85} />
      <Heart x={200} y={86} className="lbc-fx-heart lbc-fx-heart-2" scale={0.7} />
      <Think dx={26} dy={-12} />
    </g>
  );
}
function FrogArt() {
  return (
    <g className="lbc-body">
      <path
        d="M110 82 C150 82 170 114 170 148 C170 180 148 198 110 198 C72 198 50 180 50 148 C50 114 70 82 110 82 Z"
        fill="#A6D18E"
      />
      <ellipse cx="110" cy="176" rx="34" ry="20" fill="#EAF5DE" opacity=".85" />
      <circle cx="78" cy="66" r="23" fill="#A6D18E" />
      <circle cx="142" cy="66" r="23" fill="#A6D18E" />
      <g fill="#8FBE7B">
        <ellipse cx="84" cy="196" rx="15" ry="8" />
        <ellipse cx="136" cy="196" rx="15" ry="8" />
      </g>
      <ellipse className="lbc-throat" cx="110" cy="160" rx="18" ry="11" fill="#DCEFCB" />
      <ellipse className="lbc-accent" cx="60" cy="122" rx="10" ry="6" fill="#F4B5A6" opacity=".5" />
      <ellipse
        className="lbc-accent"
        cx="160"
        cy="122"
        rx="10"
        ry="6"
        fill="#F4B5A6"
        opacity=".5"
      />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <circle cx="78" cy="66" r="16" fill="#FFFDF5" />
          <g className="lbc-pupil">
            <circle cx="78" cy="68" r="7" fill="#2F3B33" />
            <circle cx="75.6" cy="65" r="2.4" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <circle cx="142" cy="66" r="16" fill="#FFFDF5" />
          <g className="lbc-pupil">
            <circle cx="142" cy="68" r="7" fill="#2F3B33" />
            <circle cx="139.6" cy="65" r="2.4" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#2F3B33"
        strokeWidth="3.8"
        strokeLinecap="round"
      >
        <path d="M68 68 q10 -10 20 0" />
        <path d="M132 68 q10 -10 20 0" />
      </g>
      <g className="lbc-mouths" fill="none" stroke="#3E5C46" strokeWidth="4" strokeLinecap="round">
        <path className="lbc-m lbc-m-smile" d="M72 132 Q110 156 148 132" />
        <path
          className="lbc-m lbc-m-big"
          d="M76 130 Q110 170 144 130 Z"
          fill="#3F5D4B"
          stroke="none"
        />
      </g>
      <ellipse className="lbc-m lbc-m-big" cx="110" cy="152" rx="11" ry="6" fill="#EF8E8E" />
      <g transform="translate(56 84)">
        <circle
          className="lbc-fx lbc-fx-bubble"
          cx="0"
          cy="0"
          r="6"
          fill="none"
          stroke="#6FAEC4"
          strokeWidth="2.2"
        />
      </g>
      <g transform="translate(170 66)">
        <circle
          className="lbc-fx lbc-fx-bubble lbc-fx-bubble-2"
          cx="0"
          cy="0"
          r="4"
          fill="none"
          stroke="#6FAEC4"
          strokeWidth="2"
        />
      </g>
      <g transform="translate(160 100)">
        <circle
          className="lbc-fx lbc-fx-bubble lbc-fx-bubble-3"
          cx="0"
          cy="0"
          r="3.2"
          fill="none"
          stroke="#6FAEC4"
          strokeWidth="2"
        />
      </g>
      <Think />
    </g>
  );
}

function PenguinArt() {
  return (
    <g className="lbc-body">
      <path
        className="lbc-flipper lbc-flipper-l"
        d="M64 116 C46 128 42 156 52 172 C62 166 70 142 72 122 Z"
        fill="#3F506C"
      />
      <path
        className="lbc-flipper lbc-flipper-r"
        d="M156 116 C174 128 178 156 168 172 C158 166 150 142 148 122 Z"
        fill="#3F506C"
      />
      <ellipse cx="86" cy="199" rx="15" ry="6.5" fill="#F2A83B" />
      <ellipse cx="134" cy="199" rx="15" ry="6.5" fill="#F2A83B" />
      <path
        d="M110 42 C148 42 166 86 164 130 C162 172 142 198 110 198 C78 198 58 172 56 130 C54 86 72 42 110 42 Z"
        fill="#4E607E"
      />
      <path
        d="M110 72 C140 72 150 112 148 146 C146 178 132 196 110 196 C88 196 74 178 72 146 C70 112 80 72 110 72 Z"
        fill="#FFFDF8"
      />
      <ellipse cx="110" cy="96" rx="33" ry="27" fill="#FFFDF8" />
      <path d="M74 122 Q110 142 146 122 L143 137 Q110 157 77 137 Z" fill="#E07A4F" />
      <path d="M136 136 q10 12 6 24 q-8 -4 -13 -16 z" fill="#D06C42" />
      <path d="M98 108 L110 100 L122 108 L110 121 Z" fill="#F2A83B" />
      <path
        d="M100 108 Q110 114 120 108"
        fill="none"
        stroke="#D98C22"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <ellipse
        className="lbc-accent"
        cx="80"
        cy="110"
        rx="8"
        ry="4.6"
        fill="#F5B1A4"
        opacity=".55"
      />
      <ellipse
        className="lbc-accent"
        cx="140"
        cy="110"
        rx="8"
        ry="4.6"
        fill="#F5B1A4"
        opacity=".55"
      />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="96" cy="94" r="5.4" fill="#3B2F29" />
            <circle cx="94.4" cy="92.2" r="1.8" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="124" cy="94" r="5.4" fill="#3B2F29" />
            <circle cx="122.4" cy="92.2" r="1.8" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#3B2F29"
        strokeWidth="3.4"
        strokeLinecap="round"
      >
        <path d="M89 96 q7 -8 14 0" />
        <path d="M117 96 q7 -8 14 0" />
      </g>
      <Snowflake x={168} y={48} className="lbc-fx-snow" />
      <Snowflake x={48} y={74} className="lbc-fx-snow lbc-fx-snow-2" fill="#D6E4F5" />
      <Snowflake x={176} y={86} className="lbc-fx-snow lbc-fx-snow-3" fill="#E3EEFA" />
      <Think />
    </g>
  );
}

function FoxArt() {
  return (
    <g className="lbc-body">
      {/* two fluffy tails sweeping up behind the back, white-tipped */}
      <g className="lbc-fox-tail lbc-fox-tail-1">
        <ellipse cx="168" cy="126" rx="17" ry="36" transform="rotate(14 168 126)" fill="#F6C4A6" />
        <ellipse cx="174" cy="93" rx="6" ry="10.5" transform="rotate(14 174 93)" fill="#FFF6EC" />
      </g>
      <g className="lbc-fox-tail lbc-fox-tail-2">
        <ellipse cx="180" cy="120" rx="22" ry="42" transform="rotate(30 180 120)" fill="#EE9A6B" />
        <ellipse cx="198" cy="87" rx="7" ry="14" transform="rotate(30 198 87)" fill="#FFF6EC" />
      </g>
      {/* far legs (behind the body) */}
      <rect x="122" y="146" width="15" height="54" rx="7.5" fill="#E48855" />
      <ellipse cx="129.5" cy="199" rx="11" ry="5.8" fill="#E48855" />
      <rect x="170" y="146" width="15" height="54" rx="7.5" fill="#E48855" />
      <ellipse cx="177.5" cy="199" rx="10.5" ry="5.8" fill="#E48855" />
      {/* standing body with white belly */}
      <ellipse cx="131" cy="142" rx="46" ry="28" fill="#EE9A6B" />
      <ellipse cx="123" cy="150" rx="29" ry="12" fill="#FFF6EC" />
      {/* near hind leg, same fill as the body so it grows out of it seamlessly */}
      <rect x="143" y="138" width="19" height="62" rx="9.5" fill="#EE9A6B" />
      <ellipse cx="152.5" cy="199" rx="12.5" ry="6.5" fill="#E48855" />
      {/* raised foreleg holding the lantern string */}
      <path
        d="M124 130 C110 130 98 135 89 143 C83 149 85 161 95 160 C107 160 120 155 128 150 Z"
        fill="#EE9A6B"
      />
      <ellipse cx="88" cy="156" rx="7" ry="5.4" fill="#FFF6EC" />
      {/* paper lantern held in the paw */}
      <g className="lbc-lantern">
        <path d="M88 161 v9" stroke="#E9C271" strokeWidth="2" strokeLinecap="round" fill="none" />
        <ellipse
          className="lbc-glow"
          cx="88"
          cy="188"
          rx="16"
          ry="17"
          fill="#F9DE9C"
          opacity=".35"
        />
        <rect x="79" y="170" width="18" height="5" rx="2.5" fill="#E9C271" />
        <ellipse cx="88" cy="187" rx="11" ry="13" fill="#D8655E" />
        <ellipse cx="88" cy="187" rx="5" ry="7" fill="#F9DE9C" opacity=".9" />
        <rect x="80" y="198" width="16" height="4.5" rx="2.2" fill="#E9C271" />
        <path d="M88 203 v8" stroke="#E9C271" strokeWidth="2" strokeLinecap="round" fill="none" />
        <circle cx="88" cy="214" r="3" fill="#D8655E" />
      </g>
      {/* red collar with gold bell */}
      <path
        d="M100 112 C106 122 120 128 136 127 L134 138 C116 139 102 132 96 121 Z"
        fill="#D8655E"
      />
      <circle cx="126" cy="134" r="4.2" fill="#E9C271" />
      {/* profile head, long pointed muzzle facing left */}
      <g transform="translate(98 96)">
        <path d="M-16 -26 L-10 -76 L14 -24 Z" fill="#EE9A6B" />
        <path d="M-11.5 -64 L-10 -76 L-5.5 -64 Z" fill="#4A3A32" />
        <path
          d="M30 0 C30 -20 16 -32 -2 -32 C-16 -32 -28 -24 -40 -12 C-50 -4 -60 0 -68 2 C-72 3 -72 9 -67 11 C-56 16 -42 19 -30 21 C-16 26 -2 30 10 29 C24 27 30 14 30 0 Z"
          fill="#EE9A6B"
        />
        <path d="M20 18 L44 26 L24 38 Z" fill="#EE9A6B" />
        <path
          d="M-71 10 C-59 15 -45 19 -31 21 C-17 24 -3 27 9 29 L8 35 C-6 35 -22 32 -34 28 C-48 24 -62 18 -73 12 Z"
          fill="#FFF6EC"
        />
        <path d="M2 -28 L22 -76 L30 -14 Z" fill="#EE9A6B" />
        <path d="M17.6 -65 L22 -76 L23.8 -62 Z" fill="#4A3A32" />
        <path d="M7 -28 L21 -64 L26 -20 Z" fill="#F6C4B4" />
        {/* plum-blossom hairpin by the ear */}
        <g transform="translate(33 -26)">
          <path
            d="M2 2 L15 -13"
            stroke="#E9C271"
            strokeWidth="2.6"
            strokeLinecap="round"
            fill="none"
          />
          <circle cx="16" cy="-14" r="2.6" fill="#E9C271" />
          <g fill="#D8655E">
            <circle cx="0" cy="-6" r="4.4" />
            <circle cx="5.6" cy="-1.8" r="4.4" />
            <circle cx="3.4" cy="4.6" r="4.4" />
            <circle cx="-3.4" cy="4.6" r="4.4" />
            <circle cx="-5.6" cy="-1.8" r="4.4" />
          </g>
          <circle cx="0" cy="0" r="2.8" fill="#F3D27A" />
        </g>
        {/* cinnabar forehead mark */}
        <path d="M-14 -25 l2.8 4.4 l-2.8 4.4 l-2.8 -4.4 z" fill="#D8655E" />
        <circle cx="-20.2" cy="-20.4" r="1.5" fill="#D8655E" />
        <circle cx="-7.8" cy="-20.4" r="1.5" fill="#D8655E" />
        {/* blush */}
        <ellipse
          className="lbc-accent"
          cx="-34"
          cy="12"
          rx="7"
          ry="3.4"
          transform="rotate(-8 -34 12)"
          fill="#F4A392"
          opacity=".5"
        />
        {/* nose */}
        <ellipse cx="-66" cy="7" rx="5.2" ry="4.6" fill="#3B2F29" />
        {/* narrow upturned eye with liner */}
        <g className="lbc-eyes-open">
          <g className="lbc-eye-open">
            <g className="lbc-pupil">
              <ellipse
                cx="-14"
                cy="-6"
                rx="5.2"
                ry="6.4"
                transform="rotate(-8 -14 -6)"
                fill="#3B2F29"
              />
              <circle cx="-15.6" cy="-8.6" r="1.8" fill="#fff" />
            </g>
          </g>
          <path
            d="M-7 -8 C-2 -12 4 -14 10 -14"
            fill="none"
            stroke="#3B2F29"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </g>
        <g
          className="lbc-eyes-happy"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="3.2"
          strokeLinecap="round"
        >
          <path d="M-20 -4 C-15 -11 -7 -12 -2 -8" />
        </g>
        <g
          className="lbc-mouths"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="2.4"
          strokeLinecap="round"
        >
          <path className="lbc-m lbc-m-smile" d="M-56 17 Q-44 25 -30 18" />
          <path
            className="lbc-m lbc-m-big"
            d="M-56 17 Q-40 34 -24 17 Z"
            fill="#B84A47"
            stroke="none"
          />
        </g>
      </g>
      {/* pale crescent moon */}
      <path d="M178 26 A18 18 0 1 0 178 62 A18 18 0 0 1 178 26 Z" fill="#F3D27A" opacity=".85" />
      {/* drifting plum petals */}
      <g className="lbc-fx lbc-fx-petal" fill="#EEB0B0">
        <ellipse cx="150" cy="44" rx="4" ry="2.4" transform="rotate(-30 150 44)" />
      </g>
      <g className="lbc-fx lbc-fx-petal lbc-fx-petal-2" fill="#EEB0B0">
        <ellipse cx="130" cy="30" rx="3.4" ry="2" transform="rotate(22 130 30)" />
      </g>
      <Think />
    </g>
  );
}

function HamsterArt() {
  return (
    <g className="lbc-body">
      <g className="lbc-ears">
        <circle cx="84" cy="52" r="17" fill="#EBB86A" />
        <circle cx="136" cy="52" r="17" fill="#EBB86A" />
        <circle cx="84" cy="54" r="9" fill="#F7B7A8" />
        <circle cx="136" cy="54" r="9" fill="#F7B7A8" />
      </g>
      <ellipse cx="72" cy="196" rx="15" ry="8" fill="#EBB86A" />
      <ellipse cx="148" cy="196" rx="15" ry="8" fill="#EBB86A" />
      <ellipse cx="110" cy="168" rx="42" ry="28" fill="#F4C97A" />
      <ellipse cx="110" cy="92" rx="44" ry="40" fill="#F4C97A" />
      <path
        d="M110 54 C127 54 140 62 146 74 C136 66 123 64 110 64 C97 64 84 66 74 74 C80 62 93 54 110 54 Z"
        fill="#F8D79A"
        opacity=".85"
      />
      <g className="lbc-cheek">
        <circle cx="62" cy="128" r="44" fill="#F8D49C" />
        <circle cx="158" cy="128" r="44" fill="#F8D49C" />
      </g>
      <g stroke="#E0B978" strokeWidth="1.8" strokeLinecap="round" fill="none">
        <path d="M24 112 L6 106" />
        <path d="M22 126 L4 128" />
        <path d="M196 112 L214 106" />
        <path d="M198 126 L216 128" />
      </g>
      <ellipse
        className="lbc-accent"
        cx="78"
        cy="106"
        rx="9"
        ry="5.4"
        fill="#F7B7A8"
        opacity=".6"
      />
      <ellipse
        className="lbc-accent"
        cx="142"
        cy="106"
        rx="9"
        ry="5.4"
        fill="#F7B7A8"
        opacity=".6"
      />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="94" cy="88" r="4.6" fill="#3B2F29" />
            <circle cx="92.78" cy="86.2" r="1.5" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="126" cy="88" r="4.6" fill="#3B2F29" />
            <circle cx="124.78" cy="86.2" r="1.5" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#3B2F29"
        strokeWidth="3"
        strokeLinecap="round"
      >
        <path d="M88 89 q6 -7 12 0" />
        <path d="M120 89 q6 -7 12 0" />
      </g>
      <ellipse cx="110" cy="99" rx="5" ry="3.6" fill="#E58C93" />
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#6B4A32"
        strokeWidth="2.6"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M105 105 Q107.5 108 110 105 Q112.5 108 115 105" />
        <path
          className="lbc-m lbc-m-big"
          d="M103 104 Q110 119 117 104 Z"
          fill="#7C403A"
          stroke="none"
        />
      </g>
      <g transform="translate(125 107) rotate(34)">
        <g className="lbc-seed">
          <ellipse cx="0" cy="0" rx="6" ry="10" fill="#6B4A32" />
          <path d="M-2.6 -6 L2.6 6" stroke="#C9A983" strokeWidth="1.5" />
        </g>
      </g>
      <ellipse cx="98" cy="172" rx="14" ry="9" fill="#F0BC72" />
      <ellipse cx="122" cy="172" rx="14" ry="9" fill="#F0BC72" />
      <Sparkle x={40} y={52} className="lbc-fx-spark" fill="#F7B267" scale={0.75} />
      <Sparkle x={176} y={62} className="lbc-fx-spark lbc-fx-spark-2" fill="#F7B267" scale={0.65} />
      <Think />
    </g>
  );
}

function KoalaArt() {
  return (
    <g className="lbc-body">
      <g className="lbc-ears">
        <circle cx="62" cy="76" r="25" fill="#B7B2AC" />
        <circle cx="158" cy="76" r="25" fill="#B7B2AC" />
        <circle cx="62" cy="78" r="14" fill="#EDE4DD" />
        <circle cx="158" cy="78" r="14" fill="#EDE4DD" />
      </g>
      <path
        d="M110 56 C154 56 172 98 170 140 C168 178 146 198 110 198 C74 198 52 178 50 140 C48 98 66 56 110 56 Z"
        fill="#ABA69F"
      />
      <ellipse cx="110" cy="160" rx="38" ry="32" fill="#EFEAE3" />
      <g className="lbc-branch">
        <path
          d="M132 160 C148 158 160 150 170 138"
          stroke="#8A9A6B"
          strokeWidth="4"
          fill="none"
          strokeLinecap="round"
        />
        <g transform="translate(158 146) rotate(-30)">
          <ellipse className="lbc-leaf" cx="0" cy="0" rx="4.5" ry="10" fill="#A6BE8B" />
        </g>
        <g transform="translate(168 136) rotate(20)">
          <ellipse className="lbc-leaf" cx="0" cy="0" rx="4.5" ry="10" fill="#A6BE8B" />
        </g>
      </g>
      <ellipse className="lbc-accent" cx="72" cy="128" rx="10" ry="6" fill="#F2A79C" opacity=".5" />
      <ellipse
        className="lbc-accent"
        cx="148"
        cy="128"
        rx="10"
        ry="6"
        fill="#F2A79C"
        opacity=".5"
      />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="86" cy="110" r="5.4" fill="#3B2F29" />
            <circle cx="84.4" cy="108.2" r="1.8" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="134" cy="110" r="5.4" fill="#3B2F29" />
            <circle cx="132.4" cy="108.2" r="1.8" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#3B2F29"
        strokeWidth="3.2"
        strokeLinecap="round"
      >
        <path d="M78 112 q8 -8 16 0" />
        <path d="M126 112 q8 -8 16 0" />
      </g>
      <ellipse cx="110" cy="126" rx="11" ry="14" fill="#49413F" />
      <ellipse cx="106" cy="121" rx="3.4" ry="4.4" fill="#6F6461" />
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#4A3A32"
        strokeWidth="2.8"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M102 146 Q106 150 110 146 Q114 150 118 146" />
        <path className="lbc-m lbc-m-big" d="M102 146 Q106 150 110 146 Q114 150 118 146" />
      </g>
      <ellipse cx="86" cy="196" rx="15" ry="8" fill="#9D9891" />
      <ellipse cx="134" cy="196" rx="15" ry="8" fill="#9D9891" />
      <g transform="translate(158 64) rotate(-20)">
        <ellipse className="lbc-fx lbc-fx-leaf" cx="0" cy="0" rx="4.5" ry="10" fill="#A6BE8B" />
      </g>
      <g transform="translate(48 94) rotate(24)">
        <ellipse
          className="lbc-fx lbc-fx-leaf lbc-fx-leaf-2"
          cx="0"
          cy="0"
          rx="4"
          ry="9"
          fill="#B4CB99"
        />
      </g>
      <Think />
    </g>
  );
}

function SealArt() {
  return (
    <g className="lbc-body">
      <path
        className="lbc-flipper lbc-flipper-l"
        d="M64 124 C46 134 44 158 56 172 C66 168 72 148 74 128 Z"
        fill="#94B2C5"
      />
      <path
        className="lbc-flipper lbc-flipper-r"
        d="M156 124 C174 134 176 158 164 172 C154 168 148 148 146 128 Z"
        fill="#94B2C5"
      />
      <path d="M92 196 Q78 201 68 192 Q82 189 92 196 Z" fill="#94B2C5" />
      <path d="M128 196 Q142 201 152 192 Q138 189 128 196 Z" fill="#94B2C5" />
      <path
        d="M110 46 C146 46 164 88 166 132 C168 174 148 198 110 198 C72 198 52 174 54 132 C56 88 74 46 110 46 Z"
        fill="#A9C3D2"
      />
      <path
        d="M110 78 C138 78 148 116 146 148 C144 178 130 196 110 196 C90 196 76 178 74 148 C72 116 82 78 110 78 Z"
        fill="#E8F2F6"
      />
      <ellipse
        className="lbc-accent"
        cx="72"
        cy="128"
        rx="9"
        ry="5.4"
        fill="#F5B3A8"
        opacity=".6"
      />
      <ellipse
        className="lbc-accent"
        cx="148"
        cy="128"
        rx="9"
        ry="5.4"
        fill="#F5B3A8"
        opacity=".6"
      />
      <g stroke="#6E8797" strokeWidth="2" strokeLinecap="round" fill="none" opacity=".9">
        <path d="M78 116 L54 110" />
        <path d="M78 122 L52 124" />
        <path d="M80 128 L56 136" />
        <path d="M142 116 L166 110" />
        <path d="M142 122 L168 124" />
        <path d="M140 128 L164 136" />
      </g>
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="88" cy="106" r="6.4" fill="#3B2F29" />
            <circle cx="86" cy="103.4" r="2.1" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="132" cy="106" r="6.4" fill="#3B2F29" />
            <circle cx="130" cy="103.4" r="2.1" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#3B2F29"
        strokeWidth="3.5"
        strokeLinecap="round"
      >
        <path d="M80 108 q8 -9 16 0" />
        <path d="M124 108 q8 -9 16 0" />
      </g>
      <path d="M104 119 Q110 116 116 119 Q113 125 110 125.5 Q107 125 104 119 Z" fill="#4A3A32" />
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#4A3A32"
        strokeWidth="2.8"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M102 131 Q106 135 110 131 Q114 135 118 131" />
        <path
          className="lbc-m lbc-m-big"
          d="M99 130 Q110 150 121 130 Z"
          fill="#7C4B45"
          stroke="none"
        />
      </g>
      <g transform="translate(156 72) rotate(14)">
        <path
          className="lbc-starfish"
          d="M0 -12 L3.5 -3.8 L12 -3 L5.5 2.6 L7.6 11 L0 6.4 L-7.6 11 L-5.5 2.6 L-12 -3 L-3.5 -3.8 Z"
          fill="#F6B08C"
        />
      </g>
      <g transform="translate(56 84)">
        <circle
          className="lbc-fx lbc-fx-bubble"
          cx="0"
          cy="0"
          r="6.5"
          fill="none"
          stroke="#7FB4C9"
          strokeWidth="2.2"
        />
      </g>
      <g transform="translate(176 62)">
        <circle
          className="lbc-fx lbc-fx-bubble lbc-fx-bubble-2"
          cx="0"
          cy="0"
          r="4.5"
          fill="none"
          stroke="#7FB4C9"
          strokeWidth="2"
        />
      </g>
      <g transform="translate(178 96)">
        <circle
          className="lbc-fx lbc-fx-bubble lbc-fx-bubble-3"
          cx="0"
          cy="0"
          r="3.4"
          fill="none"
          stroke="#7FB4C9"
          strokeWidth="2"
        />
      </g>
      <Think />
    </g>
  );
}

function HedgehogArt() {
  return (
    <g className="lbc-body">
      <path
        className="lbc-spikes"
        d="M50 172 L34 152 L54 138 L42 114 L66 106 L62 80 L88 82 L92 54 L114 66 L130 42 L144 66 L170 58 L168 86 L190 100 L176 120 L192 142 L168 152 L164 176 Z"
        fill="#8B6247"
      />
      <path
        d="M76 100 L84 120 M102 78 L106 102 M130 74 L128 100 M156 96 L150 118 M66 126 L86 140 M160 128 L146 142"
        stroke="#A27757"
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M110 96 C140 96 158 122 158 150 C158 178 138 196 110 196 C82 196 62 178 62 150 C62 122 80 96 110 96 Z"
        fill="#E8C9A6"
      />
      <circle cx="78" cy="112" r="10" fill="#D9B38C" />
      <circle cx="142" cy="112" r="10" fill="#D9B38C" />
      <circle cx="78" cy="112" r="5" fill="#F0CFC0" />
      <circle cx="142" cy="112" r="5" fill="#F0CFC0" />
      <ellipse
        className="lbc-accent"
        cx="78"
        cy="150"
        rx="10"
        ry="6.6"
        fill="#F4A392"
        opacity=".6"
      />
      <ellipse
        className="lbc-accent"
        cx="142"
        cy="150"
        rx="10"
        ry="6.6"
        fill="#F4A392"
        opacity=".6"
      />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="94" cy="138" r="5.4" fill="#3B2F29" />
            <circle cx="92.4" cy="136" r="1.8" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="126" cy="138" r="5.4" fill="#3B2F29" />
            <circle cx="124.4" cy="136" r="1.8" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#3B2F29"
        strokeWidth="3.2"
        strokeLinecap="round"
      >
        <path d="M86 140 q8 -8 16 0" />
        <path d="M118 140 q8 -8 16 0" />
      </g>
      <ellipse cx="110" cy="152" rx="5" ry="4" fill="#4A3A32" />
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#4A3A32"
        strokeWidth="2.6"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M103 158 Q106.5 162 110 158 Q113.5 162 117 158" />
        <path
          className="lbc-m lbc-m-big"
          d="M101 157 Q110 172 119 157 Z"
          fill="#7C403A"
          stroke="none"
        />
      </g>
      <ellipse cx="88" cy="195" rx="11" ry="6" fill="#C99F77" />
      <ellipse cx="132" cy="195" rx="11" ry="6" fill="#C99F77" />
      <ellipse cx="72" cy="172" rx="10" ry="7" fill="#D9B38C" />
      <ellipse cx="148" cy="172" rx="10" ry="7" fill="#D9B38C" />
      <g className="lbc-berry" transform="translate(140 60)">
        <circle cx="0" cy="0" r="11" fill="#E0604F" />
        <circle cx="-3.4" cy="-3.4" r="3" fill="#F29B8C" opacity=".8" />
        <path d="M0 -11 q4 -8 12 -8 q-2 9 -12 10 z" fill="#7FA85A" />
        <path d="M0 -11 v-5" stroke="#6B4A32" strokeWidth="2.4" strokeLinecap="round" />
      </g>
      <Heart x={58} y={86} className="lbc-fx-heart" scale={0.72} />
      <Heart x={168} y={98} className="lbc-fx-heart lbc-fx-heart-2" scale={0.62} />
      <Think />
    </g>
  );
}

function WhaleArt() {
  return (
    <g className="lbc-body">
      <g className="lbc-tail">
        <path
          d="M156 176 C182 182 198 172 204 156 C192 158 180 150 176 136 C172 152 164 164 152 170 Z"
          fill="#6F97C8"
        />
      </g>
      <path
        className="lbc-flipper lbc-flipper-l"
        d="M64 144 C46 152 40 170 50 180 C62 178 72 164 74 150 Z"
        fill="#6F97C8"
      />
      <path
        className="lbc-flipper lbc-flipper-r"
        d="M156 144 C174 152 180 170 170 180 C158 178 148 164 146 150 Z"
        fill="#6F97C8"
      />
      <g className="lbc-spout">
        <path
          d="M104 54 Q94 34 82 28"
          fill="none"
          stroke="#9CC8EC"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <path
          d="M116 54 Q126 34 138 28"
          fill="none"
          stroke="#9CC8EC"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <path d="M110 54 V20" fill="none" stroke="#9CC8EC" strokeWidth="5" strokeLinecap="round" />
        <circle cx="72" cy="24" r="4.5" fill="#CFE6F7" />
        <circle cx="110" cy="14" r="5" fill="#CFE6F7" />
        <circle cx="148" cy="24" r="4.5" fill="#CFE6F7" />
      </g>
      <path
        d="M110 50 C154 50 176 92 174 136 C172 176 146 198 110 198 C74 198 48 176 46 136 C44 92 66 50 110 50 Z"
        fill="#7FA8D8"
      />
      <path
        d="M66 148 C80 138 140 138 154 148 C152 178 134 197 110 197 C86 197 68 178 66 148 Z"
        fill="#DDECF8"
      />
      <g fill="none" stroke="#C3DAEE" strokeWidth="2.6" strokeLinecap="round">
        <path d="M74 164 Q110 174 146 164" />
        <path d="M80 178 Q110 187 140 178" />
      </g>
      <ellipse className="lbc-accent" cx="72" cy="134" rx="10" ry="6" fill="#F4A6B4" opacity=".5" />
      <ellipse
        className="lbc-accent"
        cx="148"
        cy="134"
        rx="10"
        ry="6"
        fill="#F4A6B4"
        opacity=".5"
      />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="90" cy="116" r="6.6" fill="#2F4363" />
            <circle cx="88" cy="113" r="2.2" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="130" cy="116" r="6.6" fill="#2F4363" />
            <circle cx="128" cy="113" r="2.2" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#2F4363"
        strokeWidth="3.6"
        strokeLinecap="round"
      >
        <path d="M82 118 q8 -9 16 0" />
        <path d="M122 118 q8 -9 16 0" />
      </g>
      <g
        className="lbc-mouths"
        fill="none"
        stroke="#2F4363"
        strokeWidth="2.8"
        strokeLinecap="round"
      >
        <path className="lbc-m lbc-m-smile" d="M103 134 Q106.5 138 110 134 Q113.5 138 117 134" />
        <path
          className="lbc-m lbc-m-big"
          d="M99 133 Q110 154 121 133 Z"
          fill="#3C587E"
          stroke="none"
        />
      </g>
      <g transform="translate(52 86)">
        <circle
          className="lbc-fx lbc-fx-bubble"
          cx="0"
          cy="0"
          r="6"
          fill="none"
          stroke="#8FBFE0"
          strokeWidth="2.2"
        />
      </g>
      <g transform="translate(174 76)">
        <circle
          className="lbc-fx lbc-fx-bubble lbc-fx-bubble-2"
          cx="0"
          cy="0"
          r="4.4"
          fill="none"
          stroke="#8FBFE0"
          strokeWidth="2"
        />
      </g>
      <g transform="translate(162 100)">
        <circle
          className="lbc-fx lbc-fx-bubble lbc-fx-bubble-3"
          cx="0"
          cy="0"
          r="3.2"
          fill="none"
          stroke="#8FBFE0"
          strokeWidth="2"
        />
      </g>
      <Think />
    </g>
  );
}

function DinoArt() {
  return (
    <g className="lbc-body">
      {/* thick tail curling up on the left */}
      <g className="lbc-tail">
        <path
          d="M90 196 C56 204 20 188 10 154 C5 138 9 121 20 109 C26 124 33 140 45 152 C57 164 73 168 92 164 Z"
          fill="#F6C98A"
        />
        <path
          d="M80 182 C58 186 36 172 25 148"
          fill="none"
          stroke="#2F6C68"
          strokeWidth="10"
          strokeLinecap="round"
        />
        <g
          className="lbc-plates"
          fill="#2F6C68"
          stroke="#2F6C68"
          strokeWidth="5"
          strokeLinejoin="round"
        >
          <path d="M50 170 L34 150 L60 158 Z" />
          <path d="M30 152 L14 136 L38 134 Z" />
          <path d="M18 134 L6 118 L24 118 Z" />
        </g>
      </g>
      {/* back plates behind the body */}
      <g
        className="lbc-plates"
        fill="#2F6C68"
        stroke="#2F6C68"
        strokeWidth="5"
        strokeLinejoin="round"
      >
        <path d="M70 116 L44 108 L68 134 Z" />
        <path d="M64 134 L38 146 L66 156 Z" />
      </g>
      {/* crest on the head */}
      <g
        className="lbc-plates"
        fill="#2F6C68"
        stroke="#2F6C68"
        strokeWidth="5"
        strokeLinejoin="round"
      >
        <path d="M62 54 L44 32 L80 40 Z" />
        <path d="M82 38 L84 10 L106 36 Z" />
      </g>
      {/* feet */}
      <ellipse cx="88" cy="199" rx="22" ry="12" fill="#EFB97B" />
      <ellipse cx="134" cy="200" rx="23" ry="12" fill="#EFB97B" />
      <path
        d="M98 196 v8 M106 196 v8 M142 197 v8 M150 197 v8"
        stroke="#DDA363"
        strokeWidth="2.2"
        strokeLinecap="round"
        fill="none"
      />
      {/* body */}
      <ellipse cx="112" cy="158" rx="48" ry="42" fill="#F6C98A" />
      <ellipse cx="124" cy="170" rx="31" ry="27" fill="#FFF1D6" />
      {/* tiny arms */}
      <path
        d="M142 156 C154 158 162 166 160 174 C158 180 150 178 144 172 C140 168 138 160 142 156 Z"
        fill="#EFB97B"
      />
      <path
        d="M158 172 l6 2 M154 176 l5 3"
        stroke="#DDA363"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
      {/* head */}
      <ellipse cx="102" cy="76" rx="45" ry="40" fill="#F6C98A" />
      <path d="M128 50 C154 46 180 56 187 72 C192 84 180 96 160 98 L134 98 Z" fill="#F6C98A" />
      {/* open mouth */}
      <path
        d="M124 94 L187 92 C191 104 183 122 166 130 C148 128 130 114 120 102 Z"
        fill="#8A4A3C"
      />
      <path
        d="M110 104 C132 110 158 120 174 134 C180 140 172 148 160 146 C136 142 112 128 100 114 C96 108 102 102 110 104 Z"
        fill="#EFB97B"
      />
      <ellipse cx="152" cy="126" rx="15" ry="8" transform="rotate(26 152 126)" fill="#E88E8E" />
      {/* teeth */}
      <g fill="#FFFDF8">
        <path d="M140 95 L146 105 L152 95 Z" />
        <path d="M154 95 L160 105 L166 95 Z" />
        <path d="M168 94 L173 103 L179 93 Z" />
        <path d="M132 112 L137 105 L141 115 Z" />
        <path d="M146 121 L151 113 L155 125 Z" />
      </g>
      {/* face */}
      <ellipse className="lbc-accent" cx="82" cy="96" rx="10" ry="6" fill="#F7A8A0" opacity=".55" />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="98" cy="70" r="10.5" fill="#20393A" />
            <circle cx="94.8" cy="66.4" r="3.2" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#20393A"
        strokeWidth="3.4"
        strokeLinecap="round"
      >
        <path d="M87 74 q9 -10 18 0" />
      </g>
      <ellipse cx="176" cy="68" rx="2.6" ry="3.2" fill="#2F5B58" />
      <text
        className="lbc-fx lbc-fx-roar"
        x="16"
        y="70"
        fontSize="15"
        fontWeight="700"
        fill="#2F6C68"
        fontFamily="inherit"
      >
        嗷~
      </text>
      <Sparkle x={158} y={40} className="lbc-fx-spark" fill="#F6C98A" scale={0.8} />
      <Think dx={-4} dy={-4} />
    </g>
  );
}

const CHARACTER_ART: Record<CompanionAvatarId, () => ReactNode> = {
  cat: CatArt,
  capybara: CapybaraArt,
  owl: OwlArt,
  pelican: PelicanArt,
  panda: PandaArt,
  shiba: ShibaArt,
  rabbit: RabbitArt,
  frog: FrogArt,
  penguin: PenguinArt,
  fox: FoxArt,
  hamster: HamsterArt,
  koala: KoalaArt,
  seal: SealArt,
  hedgehog: HedgehogArt,
  whale: WhaleArt,
  dino: DinoArt,
};

export interface CompanionAvatarProps {
  character: CompanionAvatarCharacter;
  /** The bot's resolved color: tints the blush and celebration effects. */
  color: string;
  identity?: string;
  size: number;
  isWorking: boolean;
  className?: string;
}

export const CompanionAvatar = memo(function CompanionAvatar({
  character,
  color,
  identity = "",
  size,
  isWorking,
  className,
}: CompanionAvatarProps) {
  const { ref, visible, reducedMotion } = useAvatarMotionVisibility(true);
  const Art = CHARACTER_ART[character.id as CompanionAvatarId];
  const seed = avatarIdentitySeed(identity || character.id);
  const phase = `-${((seed % 53) / 10).toFixed(1)}s`;

  return (
    <svg
      ref={ref}
      viewBox="0 0 220 220"
      aria-hidden="true"
      className={cn(
        "livingbot-organic-avatar livingbot-companion-avatar overflow-visible select-none",
        className,
      )}
      data-character={character.id}
      data-working={isWorking}
      data-paused={!visible || reducedMotion}
      style={
        {
          width: size,
          height: size,
          flex: "none",
          "--lbc-phase": phase,
          "--lbc-accent": color,
        } as CSSProperties
      }
    >
      {Art ? <Art /> : null}
    </svg>
  );
});
