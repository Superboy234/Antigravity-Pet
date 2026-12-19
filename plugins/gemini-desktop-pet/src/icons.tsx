import React from 'react';

const paths = {
  // Core UI icons (24×24 optical grid, balanced stroke weights for crisp 100%–150% DPI rendering)
  plus: 'M12 5.25v13.5M5.25 12h13.5',
  close: 'm6.5 6.5 11 11m0-11-11 11',
  more: 'M5.5 12h.05M12 12h.05M18.5 12h.05',
  grip: 'M9 6.5h.05M15 6.5h.05M9 12h.05M15 12h.05M9 17.5h.05M15 17.5h.05',
  bell: 'M6.5 10.2a5.5 5.5 0 1 1 11 0c0 3.15 1.25 4.25 1.8 5.2a.8.8 0 0 1-.7 1.2H5.4a.8.8 0 0 1-.7-1.2c.55-.95 1.8-2.05 1.8-5.2Zm3.6 9.3a2.1 2.1 0 0 0 3.8 0M12 4.7V3.3',
  down: 'm6.5 9.25 5.5 5.5 5.5-5.5',
  back: 'm14.5 6.5-5.5 5.5 5.5 5.5',
  arrow: 'M7.25 16.75 16.75 7.25M9 7.25h7.75V15',
  reply: 'm10 5-6.5 6 6.5 6v-3.8c5.5 0 9 1.8 10.5 5.8-.3-6.5-3.8-10.2-10.5-10.2Z',
  send: 'M12 18.75V5.25m-5.5 5.5 5.5-5.5 5.5 5.5',
  chat: 'M20.5 11.5c0 4.42-3.8 8-8.5 8a9.5 9.5 0 0 1-3.85-.82L3.75 20l1.28-4.15A7.35 7.35 0 0 1 3.5 11.5c0-4.42 3.8-8 8.5-8s8.5 3.58 8.5 8ZM8.5 10.2h7m-7 3.5h4.5',
  settings: 'M4 7.5h3.2m4.6 0H20M4 16.5h8.2m4.6 0H20M7.2 7.5a2.3 2.3 0 1 0 4.6 0 2.3 2.3 0 1 0-4.6 0Zm5 9a2.3 2.3 0 1 0 4.6 0 2.3 2.3 0 1 0-4.6 0Z',
  hide: 'm3.75 3.75 16.5 16.5M9.5 5.9A9.3 9.3 0 0 1 20.5 12c-.7 1.15-1.55 2.2-2.5 3M5.8 7.6C4.55 8.85 3.8 10.35 3.5 12c1.75 3.95 5.15 6.25 9 6 1.35-.1 2.6-.45 3.75-1.05M10 10a2.85 2.85 0 0 0 4 4',
  check: 'm5.5 12.5 4.2 4.2L18.8 7.5',
  alert: 'M12 5.5v8.2M12 17.8v.2',
  wait: 'M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16Zm0 4v4.2l2.8 1.8',
  spark: 'M10.5 3.5c0 5.5-2.5 8-7.5 8.5 5 .5 7.5 3 7.5 8.5 0-5.5 2.5-8 7.5-8.5-5-.5-7.5-3-7.5-8.5ZM19 3v5m-2.5-2.5h5',
  folder: 'M3.5 7.5a2 2 0 0 1 2-2h4.6l2 2H18.5a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2ZM3.5 10.5h17',
  file: 'M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5Zm0 0V8.5h5M9 13h6m-6 3.5h4',
  globe: 'M3.5 12a8.5 8.5 0 1 0 17 0 8.5 8.5 0 1 0-17 0Zm0 0h17M12 3.5c-3 2.7-4.5 5.6-4.5 8.5s1.5 5.8 4.5 8.5c3-2.7 4.5-5.6 4.5-8.5S15 6.2 12 3.5Z',
  search: 'M16.8 10.4a6.4 6.4 0 1 0-12.8 0 6.4 6.4 0 1 0 12.8 0Zm-1.8 4.6 5 5',
  font: 'M3.5 18.5 8.8 5.5l5.2 13M5.3 14h7m2.7-3.5h5.5M17.75 10.5v8',
  pulse: 'M3 12h4.2l2.6-7.2 3.8 14.4 2.8-7.2H21',

  // Optically refined classic rounded single-bubble glyph pair (matching 24×24 outer silhouette)
  // Quick Chat: single rounded speech bubble + centered crisp 4-point star
  starChat: 'M20.5 11.5c0 4.42-3.8 8-8.5 8a9.5 9.5 0 0 1-3.85-.82L3.75 20l1.28-4.15A7.35 7.35 0 0 1 3.5 11.5c0-4.42 3.8-8 8.5-8s8.5 3.58 8.5 8ZM12 8c.35 2.05 1.45 3.15 3.5 3.5-2.05.35-3.15 1.45-3.5 3.5-.35-2.05-1.45-3.15-3.5-3.5 2.05-.35 3.15-1.45 3.5-3.5Z',
  // Companion Murmur: matching single rounded speech bubble + centered spacious heart
  murmur: 'M20.5 11.5c0 4.42-3.8 8-8.5 8a9.5 9.5 0 0 1-3.85-.82L3.75 20l1.28-4.15A7.35 7.35 0 0 1 3.5 11.5c0-4.42 3.8-8 8.5-8s8.5 3.58 8.5 8ZM12 14.9C9.8 13.45 8.4 12.1 8.4 10.55c0-1.08.82-1.85 1.85-1.85.75 0 1.38.42 1.75 1.05.37-.63 1-1.05 1.75-1.05 1.03 0 1.85.77 1.85 1.85 0 1.55-1.4 2.9-3.6 4.35Z',
  companion: 'M20.5 11.5c0 4.42-3.8 8-8.5 8a9.5 9.5 0 0 1-3.85-.82L3.75 20l1.28-4.15A7.35 7.35 0 0 1 3.5 11.5c0-4.42 3.8-8 8.5-8s8.5 3.58 8.5 8ZM12 14.9C9.8 13.45 8.4 12.1 8.4 10.55c0-1.08.82-1.85 1.85-1.85.75 0 1.38.42 1.75 1.05.37-.63 1-1.05 1.75-1.05 1.03 0 1.85.77 1.85 1.85 0 1.55-1.4 2.9-3.6 4.35Z',
  clearAll: 'M4 7h12M4 12h9M4 17h6m5.5-4.5 4.5 4.5m0-4.5-4.5 4.5',
  copy: 'M9 9.5a2 2 0 0 1 2-2h7.5a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2Zm-5.5 5V6a2 2 0 0 1 2-2H14',
  chevronLeft: 'm14.5 6.5-5.5 5.5 5.5 5.5',
  chevronRight: 'm9.5 6.5 5.5 5.5-5.5 5.5',
  compactBar: 'M4.25 14.5a2.5 2.5 0 0 1 2.5-2.5h10.5a2.5 2.5 0 0 1 0 5H6.75a2.5 2.5 0 0 1-2.5-2.5ZM9 14.5h.05M12 14.5h.05M15 14.5h.05M8.75 8.5 12 5.25 15.25 8.5',
  minus: 'M5 12h14',
  eye: 'M2.5 12c2.2-4.2 5.6-6.5 9.5-6.5s7.3 2.3 9.5 6.5c-2.2 4.2-5.6 6.5-9.5 6.5S4.7 16.2 2.5 12Zm6.5 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z',
  trash: 'M4.5 7h15M9.5 7V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v2m-7.5 0 .8 11.2a2 2 0 0 0 2 1.8h4.4a2 2 0 0 0 2-1.8L17 7m-6.5 4v5m3-5v5',
  reset: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9m0-4.5V9h4.5',
  shield: 'M12 3.5 5.5 6.2v5.4c0 4.2 2.8 7.6 6.5 8.9 3.7-1.3 6.5-4.7 6.5-8.9V6.2Z',
  stop: 'M7.5 7.5h9a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 15V9a1.5 1.5 0 0 1 1.5-1.5Z',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9m0-4.5V9H15',
  download: 'M12 4.5v10.5m0 0-4-4m4 4 4-4M5 18.5h14',
  rollback: 'M9 7.5 4.5 12 9 16.5M4.5 12h10a4.5 4.5 0 0 1 0 9H12',
  // Filled delicate 4-point Gemini star for resting Star-Orbit gem
  starGem: 'M12 2.5C12.7 7.6 16.4 11.3 21.5 12C16.4 12.7 12.7 16.4 12 21.5C11.3 16.4 7.6 12.7 2.5 12C7.6 11.3 11.3 7.6 12 2.5Z',
} as const;

export type IconName = keyof typeof paths;

export interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  strokeWidth?: number;
}

export interface NamedIconProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
}

export function Icon({name, size = 18, className, strokeWidth}: IconProps) {
  if (name === 'starGem') {
    return (
      <svg
        className={className ? `icon ${className}` : 'icon'}
        aria-hidden="true"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
      >
        <path d={paths.starGem} />
      </svg>
    );
  }
  const isDots = name === 'more' || name === 'grip';
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth ?? (isDots ? 2.4 : 1.75)}
    >
      <path d={paths[name]} />
    </svg>
  );
}

const makeIcon = (name: IconName) =>
  function NamedIcon(props: NamedIconProps) {
    return <Icon name={name} {...props} />;
  };

export const PlusIcon = makeIcon('plus');
export const CloseIcon = makeIcon('close');
export const MoreIcon = makeIcon('more');
export const GripIcon = makeIcon('grip');
export const BellIcon = makeIcon('bell');
export const ChevronDownIcon = makeIcon('down');
export const ChevronLeftIcon = makeIcon('chevronLeft');
export const ChevronRightIcon = makeIcon('chevronRight');
export const ArrowUpRightIcon = makeIcon('arrow');
export const ReplyIcon = makeIcon('reply');
export const SendIcon = makeIcon('send');
export const ChatIcon = makeIcon('chat');
export const StarChatIcon = makeIcon('starChat');
export const MurmurIcon = makeIcon('murmur');
export const CompanionIcon = makeIcon('companion');
export const SettingsIcon = makeIcon('settings');
export const HideIcon = makeIcon('hide');
export const EyeIcon = makeIcon('eye');
export const CheckIcon = makeIcon('check');
export const AlertIcon = makeIcon('alert');
export const WaitIcon = makeIcon('wait');
export const SparkIcon = makeIcon('spark');
export const FolderIcon = makeIcon('folder');
export const FileIcon = makeIcon('file');
export const GlobeIcon = makeIcon('globe');
export const SearchIcon = makeIcon('search');
export const FontIcon = makeIcon('font');
export const PulseIcon = makeIcon('pulse');
export const ClearAllIcon = makeIcon('clearAll');
export const CopyIcon = makeIcon('copy');
export const CompactBarIcon = makeIcon('compactBar');
export const MinusIcon = makeIcon('minus');
export const TrashIcon = makeIcon('trash');
export const ResetIcon = makeIcon('reset');
export const ShieldIcon = makeIcon('shield');
export const StopIcon = makeIcon('stop');
export const RefreshIcon = makeIcon('refresh');
export const DownloadIcon = makeIcon('download');
export const RollbackIcon = makeIcon('rollback');
