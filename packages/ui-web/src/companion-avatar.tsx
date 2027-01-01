import type { CompanionAvatarCharacter, CompanionAvatarId } from "@livingbot/core";
import { avatarIdentitySeed } from "@livingbot/core";
import type { CSSProperties, ReactNode } from "react";
import { memo } from "react";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { cn } from "./lib/utils.js";
import "./companion-avatar.css";

/**
 * The default avatar artwork: ten little characters drawn inline as SVG.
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

function CatArt() {
  return (
    <g className="lbc-body">
      {/* fluffy black tail curling up on the right, white tip */}
      <path
        className="lbc-tail"
        d="M150 196 C188 198 204 172 192 150 C186 138 170 138 164 150"
        fill="none"
        stroke="#33373F"
        strokeWidth="21"
        strokeLinecap="round"
      />
      <g fill="#33373F">
        <circle cx="193" cy="186" r="7.5" />
        <circle cx="199" cy="169" r="7.5" />
        <circle cx="190" cy="153" r="7" />
      </g>
      <circle cx="164" cy="150" r="10.5" fill="#FFFDF9" />
      {/* black ears with pink inner */}
      <g className="lbc-ears" transform="translate(0 5)">
        <path d="M60 86 C50 60 44 24 54 12 C64 2 88 18 98 40 Z" fill="#33373F" />
        <path d="M64 62 C58 44 56 26 62 18 C70 12 82 22 88 36 Z" fill="#F2B8BC" />
        <path d="M160 86 C170 60 176 24 166 12 C156 2 132 18 122 40 Z" fill="#33373F" />
        <path d="M156 62 C162 44 164 26 158 18 C150 12 138 22 132 36 Z" fill="#F2B8BC" />
      </g>
      {/* black coat body with white cow-cat belly patch */}
      <path
        d="M110 98 C146 98 168 122 172 154 C176 186 152 208 110 208 C68 208 44 186 48 154 C52 122 74 98 110 98 Z"
        fill="#33373F"
      />
      <path
        d="M110 116 C134 116 150 136 150 162 C150 188 134 206 110 206 C86 206 70 188 70 162 C70 136 86 116 110 116 Z"
        fill="#FFFDF9"
      />
      <path
        d="M78 172 C84 166 94 168 96 176 C96 184 88 188 82 186 C76 182 74 176 78 172 Z"
        fill="#33373F"
      />
      {/* white paws */}
      <ellipse cx="86" cy="200" rx="17" ry="11" fill="#FFFDF9" />
      <ellipse cx="134" cy="200" rx="17" ry="11" fill="#FFFDF9" />
      <path
        d="M80 197 v6 M86 197 v7 M92 197 v6 M128 197 v6 M134 197 v7 M140 197 v6"
        stroke="#CFC7BD"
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
      {/* black head with white blaze down to the muzzle */}
      <circle cx="110" cy="90" r="48" fill="#33373F" />
      <path
        d="M110 62 C115 62 118 72 121 84 C125 96 133 104 136 116 C139 130 128 144 110 144 C92 144 81 130 84 116 C87 104 95 96 99 84 C102 72 105 62 110 62 Z"
        fill="#FFFDF9"
      />
      <ellipse
        className="lbc-accent"
        cx="92"
        cy="124"
        rx="7"
        ry="4.5"
        fill="#F7A8A0"
        opacity=".55"
      />
      <ellipse
        className="lbc-accent"
        cx="128"
        cy="124"
        rx="7"
        ry="4.5"
        fill="#F7A8A0"
        opacity=".55"
      />
      <g stroke="#8A919D" strokeWidth="2.2" strokeLinecap="round" fill="none" opacity=".9">
        <path d="M62 102 L30 96" />
        <path d="M62 111 L30 114" />
        <path d="M158 102 L190 96" />
        <path d="M158 111 L190 114" />
      </g>
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="80" cy="88" r="11.5" fill="#F6C66D" />
            <ellipse cx="80" cy="88" rx="5.4" ry="8.4" fill="#1F232A" />
            <circle cx="76.6" cy="83.4" r="3" fill="#fff" />
          </g>
        </g>
        <g className="lbc-eye-open">
          <g className="lbc-pupil">
            <circle cx="140" cy="88" r="11.5" fill="#F6C66D" />
            <ellipse cx="140" cy="88" rx="5.4" ry="8.4" fill="#1F232A" />
            <circle cx="136.6" cy="83.4" r="3" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#FFFDF8"
        strokeWidth="3.6"
        strokeLinecap="round"
      >
        <path d="M71 90 q9 -10 18 0" />
        <path d="M131 90 q9 -10 18 0" />
      </g>
      <path d="M104 105 Q110 101 116 105 Q113 111 110 112 Q107 111 104 105 Z" fill="#EE9AA4" />
      <g className="lbc-jaw">
        <g
          className="lbc-mouths"
          fill="none"
          stroke="#3A3D45"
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
      </g>
      <g
        className="lbc-eyes-closed"
        fill="none"
        stroke="#FFFDF8"
        strokeWidth="3.6"
        strokeLinecap="round"
      >
        <path d="M71 88 q9 7 18 0" />
        <path d="M131 88 q9 7 18 0" />
      </g>
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M52 84 q-9 12 0 24" />
        <path d="M39 74 q-16 22 0 44" />
        <path d="M26 64 q-22 32 0 64" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#E8A33D" strokeWidth="3.2" strokeLinecap="round">
        <path d="M126 102 q7 10 0 20" />
        <path d="M132 95 q9 17 0 34" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="168" y="56" fontSize="14">
          z
        </text>
        <text x="182" y="40" fontSize="18">
          z
        </text>
        <text x="198" y="22" fontSize="22">
          z
        </text>
      </g>
      {/* collar and bell */}
      <path
        d="M72 139 Q110 158 148 139"
        fill="none"
        stroke="#A3CBEF"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <circle cx="110" cy="157" r="8.6" fill="#F3C653" />
      <circle cx="107" cy="154" r="2.2" fill="#FFF2C0" />
      <path
        d="M105 159 h10 M110 157 v6"
        stroke="#C99A2E"
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />
      <text
        className="lbc-fx lbc-fx-meow"
        x="12"
        y="122"
        fontSize="15"
        fontWeight="700"
        fill="#33373F"
        fontFamily="inherit"
      >
        喵~
      </text>
      <Think dx={28} dy={-30} />
    </g>
  );
}

function PumpkinArt() {
  return (
    <g className="lbc-body">
      <path
        d="M126 30 C 138 24 148 28 150 38"
        fill="none"
        stroke="#5C6B3C"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <path
        d="M100 64 C 96 46 106 28 124 20 C 128 32 122 44 128 58 C 120 62 110 64 100 64 Z"
        fill="#5C6B3C"
        stroke="#241C2B"
        strokeWidth="4.5"
        strokeLinejoin="round"
      />
      <path
        d="M110 56 C 152 56 178 84 178 122 C 178 164 148 192 110 192 C 72 192 42 164 42 122 C 42 84 68 56 110 56 Z"
        fill="#EE7A24"
        stroke="#241C2B"
        strokeWidth="5"
        strokeLinejoin="round"
      />
      <g fill="none" stroke="#B95512" strokeWidth="4" strokeLinecap="round" opacity=".5">
        <path d="M110 62 C 103 92 103 158 110 188" />
        <path d="M78 68 C 62 96 62 152 80 184" />
        <path d="M142 68 C 158 96 158 152 140 184" />
      </g>
      <ellipse
        cx="70"
        cy="94"
        rx="11"
        ry="20"
        fill="#FFB25C"
        opacity=".55"
        transform="rotate(-28 70 94)"
      />
      <ellipse
        className="lbc-jack-glow"
        cx="110"
        cy="132"
        rx="56"
        ry="46"
        fill="#FFB938"
        opacity=".3"
      />
      <g className="lbc-jack-face-calm">
        <path
          d="M78 110 L108 97 L96 128 Z"
          fill="#FFE07A"
          stroke="#FFE07A"
          strokeWidth="7"
          strokeLinejoin="round"
        />
        <path
          d="M144 111 L116 101 L123 124 Z"
          fill="#FFE07A"
          stroke="#FFE07A"
          strokeWidth="7"
          strokeLinejoin="round"
        />
        <path
          d="M110 136 L102 148 L118 148 Z"
          fill="#FFE07A"
          stroke="#FFE07A"
          strokeWidth="5"
          strokeLinejoin="round"
        />
        <g className="lbc-jaw">
          <path
            d="M64 158 Q72 150 82 156 L90 146 L100 158 L110 148 L120 158 L130 146 L138 156 Q148 150 156 158 Q152 184 110 186 Q68 184 64 158 Z"
            fill="#FFE07A"
            stroke="#FFE07A"
            strokeWidth="5"
            strokeLinejoin="round"
          />
        </g>
      </g>
      <g className="lbc-jack-face-happy">
        <path
          d="M80 114 Q92 100 104 114"
          fill="none"
          stroke="#FFE07A"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <path
          d="M116 114 Q128 100 140 114"
          fill="none"
          stroke="#FFE07A"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <path
          d="M110 138 L103 148 L117 148 Z"
          fill="#FFE07A"
          stroke="#FFE07A"
          strokeWidth="5"
          strokeLinejoin="round"
        />
        <g className="lbc-jaw">
          <path
            d="M62 156 Q86 150 92 142 L100 158 L110 148 L120 158 L128 142 Q134 150 158 156 Q152 186 110 188 Q68 186 62 156 Z"
            fill="#FFE07A"
            stroke="#FFE07A"
            strokeWidth="5"
            strokeLinejoin="round"
          />
        </g>
      </g>
      <g className="lbc-jack-face-sleep">
        <path
          d="M82 110 Q92 118 102 110"
          fill="none"
          stroke="#FFE07A"
          strokeWidth="7"
          strokeLinecap="round"
        />
        <path
          d="M118 110 Q128 118 138 110"
          fill="none"
          stroke="#FFE07A"
          strokeWidth="7"
          strokeLinecap="round"
        />
        <path
          d="M110 138 L104 147 L116 147 Z"
          fill="#FFE07A"
          stroke="#FFE07A"
          strokeWidth="5"
          strokeLinejoin="round"
        />
        <path d="M88 164 Q110 178 132 164 Q124 180 110 180 Q96 180 88 164 Z" fill="#FFE07A" />
      </g>
      <g className="lbc-jack-spark" fill="#FFD35C">
        <path d="M50 64 Q51 70 57 71 Q51 72 50 78 Q49 72 43 71 Q49 70 50 64 Z" />
        <path d="M70 44 Q71 48 75 49 Q71 50 70 54 Q69 50 65 49 Q69 48 70 44 Z" />
        <path
          d="M164 130 Q165 134 169 135 Q165 136 164 140 Q163 136 159 135 Q163 134 164 130 Z"
          opacity=".85"
        />
      </g>
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M36 104 q-8 14 0 28" />
        <path d="M24 94 q-13 24 0 48" />
        <path d="M12 84 q-18 34 0 68" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#E8912A" strokeWidth="3.4" strokeLinecap="round">
        <path d="M170 140 q7 12 0 24" />
        <path d="M176 132 q9 20 0 40" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="170" y="88" fontSize="14">
          z
        </text>
        <text x="184" y="70" fontSize="18">
          z
        </text>
        <text x="198" y="50" fontSize="22">
          z
        </text>
      </g>
      <Think dx={8} dy={-4} />
    </g>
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
        <g className="lbc-jaw">
          <path
            d="M110 118 C115 118 118 122 117 126 C116 131 113 137 110 141 C107 137 104 131 103 126 C102 122 105 118 110 118 Z"
            fill="#F0A233"
          />
          <path
            d="M110 122 C112 122 113 124 113 126 C112 130 111 134 110 137 Z"
            fill="#D9862A"
            opacity=".45"
          />
        </g>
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
        <g
          className="lbc-eyes-closed"
          fill="none"
          stroke="#33272D"
          strokeWidth="3.6"
          strokeLinecap="round"
        >
          <path d="M72 102 q12 10 24 0" />
          <path d="M124 102 q12 10 24 0" />
        </g>
        <g
          className="lbc-hear"
          fill="none"
          stroke="#7FA9C9"
          strokeWidth="3.4"
          strokeLinecap="round"
        >
          <path d="M50 96 q-9 13 0 26" />
          <path d="M37 86 q-15 23 0 46" />
          <path d="M24 76 q-21 33 0 66" />
        </g>
        <g
          className="lbc-talk"
          fill="none"
          stroke="#E07A4F"
          strokeWidth="3.2"
          strokeLinecap="round"
        >
          <path d="M180 122 q7 12 0 24" />
          <path d="M186 115 q9 19 0 38" />
        </g>
        <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
          <text x="168" y="58" fontSize="14">
            z
          </text>
          <text x="182" y="42" fontSize="18">
            z
          </text>
          <text x="198" y="24" fontSize="22">
            z
          </text>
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
          <g className="lbc-jaw">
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
        </g>
        {/* 听你说：声波从左边飘来 */}
        <g
          className="lbc-hear"
          fill="none"
          stroke="#7FA9C9"
          strokeWidth="3.4"
          strokeLinecap="round"
        >
          <path d="M46 68 q-8 14 0 28" />
          <path d="M33 58 q-14 24 0 48" />
          <path d="M20 48 q-20 34 0 68" />
        </g>
        {/* 说话：嘴边弹出的小声波 */}
        <g
          className="lbc-talk"
          fill="none"
          stroke="#F09B31"
          strokeWidth="3.2"
          strokeLinecap="round"
        >
          <path d="M208 84 q7 12 0 24" />
          <path d="M213 77 q9 19 0 38" />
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
        <g
          className="lbc-eyes-closed"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="3.2"
          strokeLinecap="round"
        >
          <path d="M104 84 q8 6 16 0" />
        </g>
        <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
          <text x="160" y="56" fontSize="14">
            z
          </text>
          <text x="174" y="40" fontSize="18">
            z
          </text>
          <text x="190" y="22" fontSize="22">
            z
          </text>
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
        <g className="lbc-jaw">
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
        <g
          className="lbc-eyes-closed"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="3.4"
          strokeLinecap="round"
        >
          <path d="M82 114 q8 6 16 0" />
          <path d="M122 114 q8 6 16 0" />
        </g>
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
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M48 92 q-9 14 0 28" />
        <path d="M35 82 q-15 24 0 48" />
        <path d="M22 72 q-21 34 0 68" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#E58BA2" strokeWidth="3.2" strokeLinecap="round">
        <path d="M162 118 q7 12 0 24" />
        <path d="M168 111 q9 19 0 38" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="176" y="124" fontSize="14">
          z
        </text>
        <text x="190" y="108" fontSize="18">
          z
        </text>
        <text x="204" y="90" fontSize="22">
          z
        </text>
      </g>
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
      <g className="lbc-jaw">
        <g
          className="lbc-mouths"
          fill="none"
          stroke="#3E5C46"
          strokeWidth="4"
          strokeLinecap="round"
        >
          <path className="lbc-m lbc-m-smile" d="M72 132 Q110 156 148 132" />
          <path
            className="lbc-m lbc-m-big"
            d="M76 130 Q110 170 144 130 Z"
            fill="#3F5D4B"
            stroke="none"
          />
        </g>
        <ellipse className="lbc-m lbc-m-big" cx="110" cy="152" rx="11" ry="6" fill="#EF8E8E" />
      </g>
      <g
        className="lbc-eyes-closed"
        fill="none"
        stroke="#2F3B33"
        strokeWidth="3.8"
        strokeLinecap="round"
      >
        <path d="M68 66 q10 8 20 0" />
        <path d="M132 66 q10 8 20 0" />
      </g>
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M44 68 q-8 13 0 26" />
        <path d="M31 58 q-14 23 0 46" />
        <path d="M18 48 q-20 33 0 66" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#5E9E76" strokeWidth="3.2" strokeLinecap="round">
        <path d="M166 126 q8 11 0 22" />
        <path d="M173 119 q10 18 0 36" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="170" y="60" fontSize="14">
          z
        </text>
        <text x="184" y="44" fontSize="18">
          z
        </text>
        <text x="200" y="26" fontSize="22">
          z
        </text>
      </g>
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
        <g className="lbc-ear-l">
          <path d="M-16 -26 L-10 -76 L14 -24 Z" fill="#EE9A6B" />
          <path d="M-11.5 -64 L-10 -76 L-5.5 -64 Z" fill="#4A3A32" />
        </g>
        <path
          d="M30 0 C30 -20 16 -32 -2 -32 C-16 -32 -28 -24 -40 -12 C-50 -4 -60 0 -68 2 C-72 3 -72 9 -67 11 C-56 16 -42 19 -30 21 C-16 26 -2 30 10 29 C24 27 30 14 30 0 Z"
          fill="#EE9A6B"
        />
        <path d="M20 18 L44 26 L24 38 Z" fill="#EE9A6B" />
        <path
          d="M-71 10 C-59 15 -45 19 -31 21 C-17 24 -3 27 9 29 L8 35 C-6 35 -22 32 -34 28 C-48 24 -62 18 -73 12 Z"
          fill="#FFF6EC"
        />
        <g className="lbc-ear-r">
          <path d="M2 -28 L22 -76 L30 -14 Z" fill="#EE9A6B" />
          <path d="M17.6 -65 L22 -76 L23.8 -62 Z" fill="#4A3A32" />
          <path d="M7 -28 L21 -64 L26 -20 Z" fill="#F6C4B4" />
        </g>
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
          className="lbc-eyes-closed"
          fill="none"
          stroke="#3B2F29"
          strokeWidth="3"
          strokeLinecap="round"
        >
          <path d="M-21 -5 C-16 1 -8 1 -3 -5" />
        </g>
        <g className="lbc-jaw">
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
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M24 96 q-7 11 0 22" />
        <path d="M13 87 q-11 20 0 40" />
        <path d="M2 78 q-16 29 0 58" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#D8655E" strokeWidth="3.2" strokeLinecap="round">
        <path d="M30 116 q-7 10 0 20" />
        <path d="M23 109 q-10 17 0 34" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="12" y="58" fontSize="14">
          z
        </text>
        <text x="24" y="40" fontSize="18">
          z
        </text>
        <text x="38" y="22" fontSize="22">
          z
        </text>
      </g>
      <Think />
    </g>
  );
}

function MickeyArt() {
  return (
    <g className="lbc-body">
      {/* thin tail curling up behind */}
      <path
        className="lbc-tail"
        d="M148 188 C176 198 194 184 190 166 C188 156 178 150 168 156"
        fill="none"
        stroke="#22232A"
        strokeWidth="4.6"
        strokeLinecap="round"
      />
      {/* thin legs and big yellow shoes */}
      <path
        d="M92 195 L90 208 M128 195 L130 208"
        fill="none"
        stroke="#22232A"
        strokeWidth="7.5"
        strokeLinecap="round"
      />
      <g transform="rotate(-8 78 208)">
        <ellipse cx="76" cy="208" rx="24" ry="12.5" fill="#F7C63F" />
        <path
          d="M54 212 Q76 222 98 212"
          fill="none"
          stroke="#DCA52B"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      </g>
      <g transform="rotate(8 144 208)">
        <ellipse cx="144" cy="208" rx="24" ry="12.5" fill="#F7C63F" />
        <path
          d="M122 212 Q144 222 166 212"
          fill="none"
          stroke="#DCA52B"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      </g>
      {/* pear-shaped black torso */}
      <path
        d="M110 134 C90 134 76 148 72 165 C69 177 74 190 86 194 L134 194 C146 190 151 177 148 165 C144 148 130 134 110 134 Z"
        fill="#22232A"
      />
      {/* puffy red shorts with two big white buttons */}
      <path
        d="M72 168 C88 160 132 160 148 168 L156 188 C148 200 132 202 110 196 C88 202 72 200 64 188 Z"
        fill="#E0352B"
      />
      <ellipse cx="95" cy="183" rx="5.6" ry="7" fill="#FFFDF8" />
      <ellipse cx="125" cy="183" rx="5.6" ry="7" fill="#FFFDF8" />
      {/* big round ears */}
      <g className="lbc-ears">
        <circle cx="62" cy="52" r="31" fill="#22232A" />
        <circle cx="158" cy="52" r="31" fill="#22232A" />
      </g>
      {/* black head, slightly wider than tall */}
      <ellipse cx="110" cy="93" rx="47" ry="44" fill="#22232A" />
      {/* cream face with a widow's peak in the middle */}
      <path
        d="M110 82 C103 71 90 68 80 77 C69 87 66 105 72 119 C79 131 96 135 110 135 C124 135 141 131 148 119 C154 105 151 87 140 77 C130 68 117 71 110 82 Z"
        fill="#F8E7CE"
      />
      {/* tall white eyes planted close together */}
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <g transform="rotate(4 96.5 88)">
            <ellipse cx="96.5" cy="88" rx="10.5" ry="14.5" fill="#FFFDF8" />
            <g className="lbc-pupil">
              <ellipse cx="98" cy="91" rx="5.5" ry="8" fill="#1F2026" />
              <circle cx="96.2" cy="88.2" r="1.9" fill="#fff" />
            </g>
          </g>
        </g>
        <g className="lbc-eye-open">
          <g transform="rotate(-4 123.5 88)">
            <ellipse cx="123.5" cy="88" rx="10.5" ry="14.5" fill="#FFFDF8" />
            <g className="lbc-pupil">
              <ellipse cx="122" cy="91" rx="5.5" ry="8" fill="#1F2026" />
              <circle cx="120.2" cy="88.2" r="1.9" fill="#fff" />
            </g>
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#22232A"
        strokeWidth="3.4"
        strokeLinecap="round"
      >
        <path d="M88 89 Q97 79 106 89" />
        <path d="M114 89 Q123 79 132 89" />
      </g>
      {/* big oval nose */}
      <ellipse cx="110" cy="111.5" rx="11.5" ry="8.5" fill="#1F2026" />
      <ellipse cx="106.4" cy="108.8" rx="3.2" ry="1.9" fill="#fff" opacity=".8" />
      {/* classic smile, or an open laughing mouth when happy */}
      <g className="lbc-jaw">
        <g
          className="lbc-mouths"
          fill="none"
          stroke="#22232A"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path className="lbc-m lbc-m-smile" d="M86 117 C95 131 125 131 134 117" />
          <path
            className="lbc-m lbc-m-big"
            d="M86 116 C94 124 126 124 134 116 C131 132 121 138 110 138 C99 138 89 132 86 116 Z"
            fill="#7C2A2A"
            strokeWidth="2.6"
          />
          <ellipse
            className="lbc-m lbc-m-big"
            cx="110"
            cy="134"
            rx="9.5"
            ry="4.8"
            fill="#E4615C"
            stroke="none"
          />
        </g>
      </g>
      <g
        className="lbc-eyes-closed"
        fill="none"
        stroke="#22232A"
        strokeWidth="3.4"
        strokeLinecap="round"
      >
        <path d="M87 90 Q97 99 107 90" />
        <path d="M113 90 Q123 99 133 90" />
      </g>
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M58 96 q-8 12 0 24" />
        <path d="M45 86 q-14 22 0 44" />
        <path d="M32 76 q-20 32 0 64" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#E0352B" strokeWidth="3.2" strokeLinecap="round">
        <path d="M78 108 q-7 11 0 22" />
        <path d="M71 101 q-10 18 0 36" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="96" y="52" fontSize="14">
          z
        </text>
        <text x="104" y="36" fontSize="18">
          z
        </text>
        <text x="112" y="18" fontSize="22">
          z
        </text>
      </g>
      {/* left arm hanging with a big white glove */}
      <path
        d="M80 152 C64 158 52 166 46 176"
        fill="none"
        stroke="#22232A"
        strokeWidth="12"
        strokeLinecap="round"
      />
      <g className="lbc-mickey-glove-l">
        <ellipse
          cx="47"
          cy="173"
          rx="8"
          ry="5"
          fill="#FFFDF8"
          stroke="#22232A"
          strokeWidth="2.2"
          transform="rotate(40 47 173)"
        />
        <circle cx="40" cy="184" r="14" fill="#FFFDF8" stroke="#22232A" strokeWidth="2.4" />
        <ellipse
          cx="52"
          cy="174"
          rx="5.5"
          ry="7.5"
          fill="#FFFDF8"
          stroke="#22232A"
          strokeWidth="2.2"
          transform="rotate(30 52 174)"
        />
        <path
          d="M33 182 L41 187 M36 178 L44 183 M39 174 L47 179"
          stroke="#C9C2B4"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </g>
      {/* right arm raised, waving a big four-fingered white glove */}
      <path
        d="M140 152 C156 148 166 138 172 124"
        fill="none"
        stroke="#22232A"
        strokeWidth="12"
        strokeLinecap="round"
      />
      <g className="lbc-mickey-glove-r">
        <ellipse
          cx="170"
          cy="127"
          rx="8"
          ry="5"
          fill="#FFFDF8"
          stroke="#22232A"
          strokeWidth="2.2"
          transform="rotate(-40 170 127)"
        />
        <ellipse
          cx="169"
          cy="108"
          rx="5.4"
          ry="8"
          fill="#FFFDF8"
          stroke="#22232A"
          strokeWidth="2.2"
          transform="rotate(-26 169 108)"
        />
        <ellipse
          cx="178"
          cy="104"
          rx="5.6"
          ry="8.6"
          fill="#FFFDF8"
          stroke="#22232A"
          strokeWidth="2.2"
        />
        <ellipse
          cx="187"
          cy="108"
          rx="5.4"
          ry="8"
          fill="#FFFDF8"
          stroke="#22232A"
          strokeWidth="2.2"
          transform="rotate(26 187 108)"
        />
        <circle cx="178" cy="117" r="12.5" fill="#FFFDF8" stroke="#22232A" strokeWidth="2.4" />
        <ellipse
          cx="166"
          cy="121"
          rx="5.5"
          ry="7.5"
          fill="#FFFDF8"
          stroke="#22232A"
          strokeWidth="2.2"
          transform="rotate(-28 166 121)"
        />
        <path
          d="M172 114 L179 121 M180 111 L187 118"
          stroke="#C9C2B4"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </g>
      <Sparkle x={30} y={42} className="lbc-fx-spark" fill="#F6C445" scale={0.7} />
      <Sparkle x={198} y={70} className="lbc-fx-spark lbc-fx-spark-2" fill="#F6C445" scale={0.62} />
      <Think dx={28} dy={-22} />
    </g>
  );
}

function PierrotArt() {
  return (
    <g className="lbc-body">
      <path
        d="M110 30 C 156 30 180 60 176 106 C 172 150 142 188 110 192 C 78 188 48 150 44 106 C 40 60 64 30 110 30 Z"
        fill="#F4E8D6"
        stroke="#241C2B"
        strokeWidth="5"
        strokeLinejoin="round"
      />
      <path
        d="M160 62 C 168 84 166 118 152 150"
        fill="none"
        stroke="#D9C3A5"
        strokeWidth="7"
        strokeLinecap="round"
        opacity=".8"
      />
      <path
        d="M110 42 L120 56 L110 70 L100 56 Z"
        fill="#D9A441"
        stroke="#241C2B"
        strokeWidth="3.5"
        strokeLinejoin="round"
      />
      <path d="M80 76 L104 102 L80 128 L56 102 Z" fill="#5D4A8A" />
      <path d="M140 76 L164 102 L140 128 L116 102 Z" fill="#C9373F" />
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <ellipse
            cx="80"
            cy="102"
            rx="15"
            ry="11"
            fill="#FFFDF6"
            stroke="#241C2B"
            strokeWidth="4"
          />
          <g className="lbc-pupil">
            <circle cx="82" cy="103" r="5.5" fill="#241C2B" />
            <circle cx="80.4" cy="101" r="1.8" fill="#fff" />
          </g>
        </g>
      </g>
      <g className="lbc-eyes-open">
        <g className="lbc-eye-open">
          <ellipse
            cx="140"
            cy="102"
            rx="15"
            ry="11"
            fill="#FFFDF6"
            stroke="#241C2B"
            strokeWidth="4"
          />
          <g className="lbc-pupil">
            <circle cx="138" cy="103" r="5.5" fill="#241C2B" />
            <circle cx="136.4" cy="101" r="1.8" fill="#fff" />
          </g>
        </g>
      </g>
      <g
        className="lbc-eyes-happy"
        fill="none"
        stroke="#241C2B"
        strokeWidth="4.5"
        strokeLinecap="round"
      >
        <path d="M68 104 Q80 92 92 104" />
        <path d="M128 104 Q140 92 152 104" />
      </g>
      <path
        d="M66 84 Q80 78 94 84"
        fill="none"
        stroke="#241C2B"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path
        d="M126 84 Q140 78 154 84"
        fill="none"
        stroke="#241C2B"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path
        className="lbc-mask-tear"
        d="M146 124 C 151 133 151 141 146 145 C 141 141 141 133 146 124 Z"
        fill="#3C7FB1"
        stroke="#241C2B"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <circle cx="58" cy="134" r="8" fill="#D9584F" opacity=".75" />
      <circle cx="162" cy="134" r="8" fill="#D9584F" opacity=".75" />
      <g
        className="lbc-eyes-closed"
        fill="none"
        stroke="#241C2B"
        strokeWidth="4.5"
        strokeLinecap="round"
      >
        <path d="M69 101 Q80 110 91 101" />
        <path d="M129 101 Q140 110 151 101" />
      </g>
      <g className="lbc-jaw">
        <path
          className="lbc-m lbc-m-smile"
          d="M78 148 Q110 166 142 148 Q136 178 110 180 Q84 178 78 148 Z"
          fill="#C9373F"
          stroke="#241C2B"
          strokeWidth="4"
          strokeLinejoin="round"
        />
        <path
          className="lbc-m lbc-m-big"
          d="M72 146 Q110 158 148 146 Q144 184 110 186 Q76 184 72 146 Z"
          fill="#B72E36"
          stroke="#241C2B"
          strokeWidth="4"
          strokeLinejoin="round"
        />
      </g>
      <circle cx="110" cy="118" r="16" fill="#C9373F" stroke="#241C2B" strokeWidth="4" />
      <circle cx="104" cy="112" r="4.6" fill="#FFD9D2" opacity=".8" />
      <path
        d="M150 54 L138 68 L143 82"
        fill="none"
        stroke="#241C2B"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <g className="lbc-mask-spark">
        <path d="M48 56 Q49 62 55 63 Q49 64 48 70 Q47 64 41 63 Q47 62 48 56 Z" fill="#F0B64C" />
        <path
          d="M110 20 Q111 24 115 25 Q111 26 110 30 Q109 26 105 25 Q109 24 110 20 Z"
          fill="#F0B64C"
        />
        <circle cx="38" cy="100" r="3.2" fill="#5D4A8A" />
        <circle cx="186" cy="142" r="3" fill="#C9373F" />
      </g>
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M36 94 q-8 12 0 24" />
        <path d="M24 84 q-14 22 0 44" />
        <path d="M12 74 q-20 32 0 64" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#C9373F" strokeWidth="3.2" strokeLinecap="round">
        <path d="M170 136 q7 12 0 24" />
        <path d="M176 129 q9 19 0 38" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="176" y="64" fontSize="14">
          z
        </text>
        <text x="190" y="48" fontSize="18">
          z
        </text>
        <text x="206" y="30" fontSize="22">
          z
        </text>
      </g>
      <Think dx={8} dy={-4} />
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
      {/* 上排牙 */}
      <g fill="#FFFDF8">
        <path d="M140 95 L146 105 L152 95 Z" />
        <path d="M154 95 L160 105 L166 95 Z" />
        <path d="M168 94 L173 103 L179 93 Z" />
      </g>
      {/* 下颌 + 舌头 + 下排牙：说话时开合 */}
      <g className="lbc-jaw">
        <path
          d="M110 104 C132 110 158 120 174 134 C180 140 172 148 160 146 C136 142 112 128 100 114 C96 108 102 102 110 104 Z"
          fill="#EFB97B"
        />
        <ellipse cx="152" cy="126" rx="15" ry="8" transform="rotate(26 152 126)" fill="#E88E8E" />
        <g fill="#FFFDF8">
          <path d="M132 112 L137 105 L141 115 Z" />
          <path d="M146 121 L151 113 L155 125 Z" />
        </g>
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
      <g
        className="lbc-eyes-closed"
        fill="none"
        stroke="#20393A"
        strokeWidth="3.4"
        strokeLinecap="round"
      >
        <path d="M88 70 q10 8 20 0" />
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
      <g className="lbc-hear" fill="none" stroke="#7FA9C9" strokeWidth="3.4" strokeLinecap="round">
        <path d="M44 72 q-7 11 0 22" />
        <path d="M32 63 q-12 20 0 40" />
        <path d="M20 54 q-17 29 0 58" />
      </g>
      <g className="lbc-talk" fill="none" stroke="#2F6C68" strokeWidth="3.2" strokeLinecap="round">
        <path d="M192 98 q7 12 0 24" />
        <path d="M198 91 q9 19 0 38" />
      </g>
      <g className="lbc-zzz" fill="#8A7A6D" fontWeight="800" fontFamily="inherit">
        <text x="176" y="48" fontSize="14">
          z
        </text>
        <text x="190" y="32" fontSize="18">
          z
        </text>
        <text x="204" y="14" fontSize="22">
          z
        </text>
      </g>
      <Sparkle x={158} y={40} className="lbc-fx-spark" fill="#F6C98A" scale={0.8} />
      <Think dx={-4} dy={-4} />
    </g>
  );
}

const CHARACTER_ART: Record<CompanionAvatarId, () => ReactNode> = {
  cat: CatArt,
  pumpkin: PumpkinArt,
  owl: OwlArt,
  pelican: PelicanArt,
  rabbit: RabbitArt,
  frog: FrogArt,
  fox: FoxArt,
  mickey: MickeyArt,
  pierrot: PierrotArt,
  dino: DinoArt,
};

/** Life-like states every companion can express; each character draws them its own way. */
export type CompanionAvatarState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "sleeping"
  | "happy";

export interface CompanionAvatarProps {
  character: CompanionAvatarCharacter;
  /** The bot's resolved color: tints the blush and celebration effects. */
  color: string;
  identity?: string;
  size: number;
  isWorking: boolean;
  /** A one-off expression such as "happy" (used when the reader gives a plain praise). */
  mood?: "happy";
  /** Explicit state; when omitted it derives from mood / isWorking. */
  state?: CompanionAvatarState;
  className?: string;
}

export const CompanionAvatar = memo(function CompanionAvatar({
  character,
  color,
  identity = "",
  size,
  isWorking,
  mood,
  state,
  className,
}: CompanionAvatarProps) {
  const { ref, visible, reducedMotion } = useAvatarMotionVisibility(true);
  const Art = CHARACTER_ART[character.id as CompanionAvatarId];
  const seed = avatarIdentitySeed(identity || character.id);
  const phase = `-${((seed % 53) / 10).toFixed(1)}s`;
  const resolvedState: CompanionAvatarState =
    state ?? (mood === "happy" ? "happy" : isWorking ? "thinking" : "idle");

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
      data-state={resolvedState}
      data-working={isWorking}
      data-mood={mood}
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
