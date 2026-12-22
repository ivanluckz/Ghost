// One line-icon family for the whole app, per the kit's Icons board: inline SVG on a 24 grid, 1.7
// stroke, round caps and joins, currentColor. The only filled glyphs are the mark, stop, play and
// dots. Never emoji. Every icon is decorative (aria-hidden): the button or label that
// holds it carries the words. `size` sets the rendered box; the stroke scales with it.
const base = (size, strokeWidth) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
  className: 'ic'
})

const make = (paths) =>
  function Icon({ size = 20, strokeWidth = 1.7, className = '' }) {
    const p = base(size, strokeWidth)
    return (
      <svg {...p} className={className ? `ic ${className}` : 'ic'}>
        {paths}
      </svg>
    )
  }

export const IconSidebar = make(<><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M9.5 4.5v15" /></>)
export const IconPlus = make(<path d="M12 5v14M5 12h14" />)
export const IconChat = make(<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />)
export const IconVoiceOn = make(<><path d="M11 5 6 9H2v6h4l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" /></>)
export const IconVoiceOff = make(<><path d="M11 5 6 9H2v6h4l5 4z" /><path d="m16 9 6 6M22 9l-6 6" /></>)
export const IconSound = make(<><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>)
export const IconSoundOff = make(<><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /><path d="M2 2l20 20" /></>)
export const IconMirror = make(<><rect x="2" y="4" width="13" height="10" rx="2" /><path d="M18 8h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2v-1" /></>)
export const IconTerminal = make(<path d="m4 17 6-6-6-6M12 19h8" />)
export const IconActivity = make(<><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M14.5 4.5v15" /></>)
export const IconSettings = make(<><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>)
export const IconMinimize = make(<path d="M6 12h12" />)
export const IconMaximize = make(<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />)
export const IconClose = make(<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />)
export const IconEye = make(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>)
export const IconPlay = make(<path d="M6 4l14 8-14 8z" />)
export const IconAlert = make(<><path d="M12 4.2L21 19.5H3z" /><path d="M12 10v4.2M12 17v.01" /></>)
export const IconBranch = make(<><path d="M6 3v9a4 4 0 0 0 4 4h9" /><path d="m15 12 4 4-4 4" /></>)
export const IconChevronRight = make(<path d="m9.5 6 6 6-6 6" />)
export const IconChevronDown = make(<path d="m6 9 6 6 6-6" />)
export const IconBolt = make(<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" />)
export const IconLive = make(<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />)
export const IconMic = make(<><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0M12 17v4" /></>)
export const IconStop = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="ic">
    <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />
  </svg>
)
// Take over (the hand) and Resume (filled play), from the Icons board.
export const IconHand = make(<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V5.5a1.5 1.5 0 0 1 3 0V12M17 9.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7l-2.7-3.6a1.6 1.6 0 0 1 2.5-2L8 14" />)
export const IconResume = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="ic">
    <path d="M8 5.8v12.4a.8.8 0 0 0 1.2.7l10-6.2a.8.8 0 0 0 0-1.4l-10-6.2A.8.8 0 0 0 8 5.8z" fill="currentColor" />
  </svg>
)
export const IconAttach = make(<path d="M20 11.5l-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />)
export const IconReturn = make(<path d="M19 5v6a3 3 0 0 1-3 3H6M10 10l-4 4 4 4" />)
export const IconSend = make(<path d="M12 19V5M6 11l6-6 6 6" />)
export const IconGlobe = make(<><circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20" /></>)
export const IconBook = make(<><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z" /><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" /></>)
export const IconCamera = make(<><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M8 6l2-3h4l2 3" /><circle cx="12" cy="13" r="3.5" /></>)
export const IconPointer = make(<path d="M5 3.5l14 7.6-6.3 1.6-2.7 6.8z" />)
export const IconKeyboard = make(<><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10" /></>)
export const IconArrowLeft = make(<path d="M19 12H5M11 5l-7 7 7 7" />)
export const IconRefresh = make(<><path d="M20 12a8 8 0 1 1-2.34-5.66" /><path d="M20 4v5h-5" /></>)
export const IconFile = make(<><path d="M7 3.5h7l4.5 4.5v12.5H7z" /><path d="M14 3.5V8h4.5" /></>)
export const IconFilePlus = make(<><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M12 12v6M9 15h6" /></>)
export const IconPencil = make(<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></>)
export const IconMove = make(<path d="M7 7h13l-3-3M17 17H4l3 3" />)
export const IconTrash = make(<><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /></>)
export const IconUndo = make(<><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-4" /></>)
export const IconSearch = make(<><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.3-4.3" /></>)
export const IconDownload = make(<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" />)
export const IconBell = make(<><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" /></>)
export const IconClock = make(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>)
export const IconMemory = make(<><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5M3 12c0 1.7 4 3 9 3s9-1.3 9-3" /></>)
export const IconPhone = make(<><rect x="6" y="2" width="12" height="20" rx="2" /><path d="M11 18h2" /></>)
export const IconCpu = make(<><rect x="5" y="5" width="14" height="14" rx="2" /><path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" /></>)
export const IconSun = make(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>)
export const IconClipboard = make(<><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" /></>)
export const IconMonitor = make(<><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></>)
export const IconTool = make(<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z" />)
export const IconShield = make(<><path d="M12 3.2l7.5 2.9v5.6c0 4.4-3.1 8.2-7.5 9.4-4.4-1.2-7.5-5-7.5-9.4V6.1z" /><path d="M12 8.2v4.6M12 16.1v.01" /></>)
export const IconCheck = make(<path d="M5 12.5l4.5 4.5L19 7.5" />)
export const IconX = make(<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />)
// The kit's conic spinner (.gp-spin): a crimson comet on a ring. Sized like the icons.
export const IconSpinner = ({ size = 16 }) => (
  <i className="gp-spin ic-spin-kit" aria-hidden="true" style={{ width: size, height: size }} />
)
export const IconSparkle = make(<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />)
export const IconWait = make(<><path d="M6 2h12M6 22h12M7 2c0 5 10 7 10 10S7 17 7 22M17 2c0 5-10 7-10 10s10 5 10 10" /></>)
export const IconMoon = make(<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" />)
