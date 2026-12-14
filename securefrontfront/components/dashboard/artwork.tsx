import type { EvidencePhotoType, ThumbnailType } from './types';

/** Bespoke SVG artwork: renders crisply with no external image requests. */
export function ProductArtwork({ type, variant = 'thumb' }: { type: ThumbnailType; variant?: 'thumb' | 'hero' }) {
    const wrapperClass =
        variant === 'hero'
            ? 'w-full h-52 sm:h-60 rounded-2xl overflow-hidden bg-[#EDEDED] border border-[#222423] relative'
            : 'w-12 h-12 rounded-xl overflow-hidden bg-[#ECECEC] shrink-0 border border-white/5 relative';

    switch (type) {
        case 'ps5':
            return (
                <div className={wrapperClass}>
                    <svg viewBox="0 0 200 140" preserveAspectRatio="xMidYMid slice" className="w-full h-full">
                        <defs>
                            <linearGradient id="ps5Bg" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#DCDCDC" />
                                <stop offset="100%" stopColor="#F4F4F4" />
                            </linearGradient>
                            <linearGradient id="ps5Cast" x1="0" y1="0" x2="1" y2="1">
                                <stop offset="0%" stopColor="#9E9E9E" stopOpacity="0.45" />
                                <stop offset="100%" stopColor="#ECECEC" stopOpacity="0" />
                            </linearGradient>
                        </defs>
                        <rect width="200" height="140" fill="url(#ps5Bg)" />
                        <polygon points="0,56 200,32 200,140 0,140" fill="#F6F6F6" />
                        <line x1="0" y1="56" x2="200" y2="32" stroke="#E2E2E2" strokeWidth="1.5" />
                        <polygon points="44,82 156,108 172,94 64,70" fill="url(#ps5Cast)" />
                        {/* PS5 Slim Horizontal Console */}
                        <g transform="translate(38, 48) rotate(13)">
                            <rect x="6" y="18" width="110" height="14" rx="6" fill="#E6E6E6" stroke="#C8C8C8" strokeWidth="1" />
                            <rect x="8" y="14" width="104" height="6" rx="2.5" fill="#1A1B1E" />
                            <line x1="16" y1="16.5" x2="72" y2="16.5" stroke="#3B82F6" strokeWidth="1.5" />
                            <path
                                d="M2,8 Q58,1 116,9 L112,16 Q58,10 6,15 Z"
                                fill="#FFFFFF"
                                stroke="#D4D4D4"
                                strokeWidth="1"
                            />
                            <line x1="58" y1="5" x2="56" y2="14" stroke="#222222" strokeWidth="2" />
                        </g>
                        {/* Two DualSense Controllers */}
                        <g transform="translate(82, 92) rotate(-7)">
                            <ellipse cx="18" cy="10" rx="15" ry="8" fill="#FFFFFF" stroke="#CCCCCC" strokeWidth="1" />
                            <ellipse cx="18" cy="10" rx="7" ry="4.5" fill="#1F2124" />
                        </g>
                        <g transform="translate(118, 98) rotate(12)">
                            <ellipse cx="18" cy="10" rx="15" ry="8" fill="#FFFFFF" stroke="#CCCCCC" strokeWidth="1" />
                            <ellipse cx="18" cy="10" rx="7" ry="4.5" fill="#1F2124" />
                        </g>
                    </svg>
                </div>
            );

        case 'nike':
            return (
                <div className={wrapperClass}>
                    <svg viewBox="0 0 200 140" preserveAspectRatio="xMidYMid slice" className="w-full h-full">
                        <rect width="200" height="140" fill="#F3F3F3" />
                        <ellipse cx="102" cy="108" rx="76" ry="11" fill="#C4C4C4" opacity="0.55" />
                        {/* Back Shoe */}
                        <g transform="translate(20, 42)">
                            <path
                                d="M10,52 L98,52 C104,52 106,47 103,42 C95,34 78,31 64,26 L48,14 L32,19 L22,34 C14,36 8,42 10,52 Z"
                                fill="#DFE1E4"
                                stroke="#B3B6BA"
                                strokeWidth="1.2"
                            />
                            <path d="M8,52 L106,52 L103,60 L10,60 Z" fill="#FFFFFF" stroke="#C5C7CA" strokeWidth="1" />
                            <rect x="22" y="53.5" width="20" height="5" rx="2" fill="#4B4E53" />
                            <path d="M10,50.5 L100,50.5 C97,44 83,41 64,41 L22,41 C14,42 10,46 10,50.5 Z" fill="#989CA2" />
                            <path d="M40,40 Q60,46 82,35 Q62,40 40,37 Z" fill="#323539" />
                        </g>
                        {/* Front Shoe */}
                        <g transform="translate(56, 52)">
                            <path
                                d="M10,52 L106,52 C112,52 114,47 111,42 C103,33 84,29 68,24 L51,12 L34,17 L24,32 C14,34 8,41 10,52 Z"
                                fill="#F8F9FA"
                                stroke="#AEB1B6"
                                strokeWidth="1.2"
                            />
                            <path d="M8,52 L114,52 L111,61 L10,61 Z" fill="#FFFFFF" stroke="#BDBFC3" strokeWidth="1" />
                            <rect x="22" y="54" width="22" height="5.5" rx="2.2" fill="#383B40" />
                            <rect x="27" y="55.3" width="12" height="2.8" rx="1" fill="#9CA3AF" />
                            <path d="M10,50.5 L108,50.5 C105,43 89,40 68,40 L24,40 C14,41 10,45 10,50.5 Z" fill="#8A8E94" />
                            <path d="M10,36 L22,31 L24,41 L10,44 Z" fill="#2E3135" />
                            <line x1="48" y1="19" x2="62" y2="24" stroke="#6E7277" strokeWidth="2.8" strokeLinecap="round" />
                            <line x1="54" y1="24" x2="68" y2="29" stroke="#6E7277" strokeWidth="2.8" strokeLinecap="round" />
                            <path d="M44,39 Q66,46 88,34 Q66,40 44,36 Z" fill="#23262A" />
                        </g>
                    </svg>
                </div>
            );

        case 'iphone':
            return (
                <div className={wrapperClass}>
                    <svg viewBox="0 0 200 140" preserveAspectRatio="xMidYMid slice" className="w-full h-full">
                        <rect width="200" height="140" fill="#ECECEC" />
                        <polygon points="0,46 200,26 200,140 0,140" fill="#F6F6F6" />
                        <ellipse cx="100" cy="98" rx="72" ry="18" fill="#B8B8B8" opacity="0.48" />
                        {/* Retail Box */}
                        <g transform="translate(26, 48) rotate(-22)">
                            <rect x="0" y="0" width="72" height="38" rx="3" fill="#FFFFFF" stroke="#CCCCCC" strokeWidth="1.2" />
                            <rect x="6" y="6" width="32" height="26" rx="2" fill="#2B2F34" />
                            <circle cx="16" cy="13" r="3.4" fill="#6B7280" />
                            <circle cx="16" cy="23" r="3.4" fill="#6B7280" />
                            <circle cx="24" cy="18" r="3.4" fill="#6B7280" />
                            <rect x="44" y="9" width="18" height="3" rx="1" fill="#D1D5DB" />
                            <rect x="44" y="16" width="12" height="2.5" rx="1" fill="#E5E7EB" />
                        </g>
                        {/* iPhone 13 Pro */}
                        <g transform="translate(68, 72) rotate(-20)">
                            <rect x="0" y="0" width="92" height="48" rx="8" fill="#4B5563" stroke="#9CA3AF" strokeWidth="1.5" />
                            <rect x="3" y="3" width="86" height="42" rx="6" fill="#101216" />
                            <polygon points="5,4 48,4 26,44 5,44" fill="#FFFFFF" opacity="0.09" />
                            <rect x="3" y="15" width="5" height="17" rx="2" fill="#08090B" />
                        </g>
                    </svg>
                </div>
            );

        case 'laptop':
        default:
            return (
                <div className={wrapperClass}>
                    <svg viewBox="0 0 200 140" preserveAspectRatio="xMidYMid slice" className="w-full h-full">
                        <defs>
                            <linearGradient id="laptopShadow" x1="0" y1="0" x2="1" y2="1">
                                <stop offset="0%" stopColor="#9C9FA4" stopOpacity="0.6" />
                                <stop offset="100%" stopColor="#EDEDED" stopOpacity="0" />
                            </linearGradient>
                        </defs>
                        <rect width="200" height="140" fill="#EAEAEA" />
                        <polygon points="0,56 200,38 200,140 0,140" fill="#F7F7F7" />
                        <polygon points="40,94 112,116 172,92 102,74" fill="url(#laptopShadow)" />
                        {/* Lid */}
                        <polygon points="42,20 106,42 106,92 42,68" fill="#C4C7CC" stroke="#9CA0A6" strokeWidth="1.2" />
                        <polygon points="45,24 103,44.5 103,89 45,66.5" fill="#16181B" />
                        <polygon points="48,28 100,46.5 100,85.5 48,64.5" fill="#262E38" />
                        <polygon points="48,28 82,40 62,70 48,64.5" fill="#425061" opacity="0.55" />
                        {/* Base & Keyboard */}
                        <polygon points="42,68 106,92 166,73 104,54" fill="#DCE0E4" stroke="#A6AAB0" strokeWidth="1.2" />
                        <polygon points="42,68 106,92 106,96 42,72" fill="#9DA2A8" />
                        <polygon points="106,92 166,73 166,77 106,96" fill="#888D94" />
                        <polygon points="56,67 104,84 144,72 98,57" fill="#22252A" />
                        <polygon points="88,80 107,87 124,81.5 105,75.5" fill="#C5C9CE" stroke="#9FA4AA" strokeWidth="0.9" />
                    </svg>
                </div>
            );
    }
};

/**
 * Evidence Photo Thumbnails for the Dispute Thread
 */
export function EvidenceArtwork({ type }: { type: EvidencePhotoType }) {
    if (type === 'crack') {
        return (
            <div className="w-14 h-14 rounded-xl overflow-hidden bg-[#D4D6D8] shrink-0 border border-white/10">
                <svg viewBox="0 0 64 64" className="w-full h-full">
                    <rect width="64" height="64" fill="#D8DADC" />
                    <polygon points="0,38 64,30 64,64 0,64" fill="#ECEEEF" />
                    <polygon points="8,14 54,24 52,44 10,36" fill="#23272D" stroke="#9CA3AF" strokeWidth="1.2" />
                    <polygon points="10,36 52,44 58,50 6,42" fill="#B8BDC4" />
                    {/* Visible Corner Screen Crack */}
                    <polyline
                        points="12,17 19,23 16,29 24,33"
                        fill="none"
                        stroke="#F8FAFC"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                    />
                    <line x1="19" y1="23" x2="25" y2="21" stroke="#E2E8F0" strokeWidth="1" />
                </svg>
            </div>
        );
    }

    return (
        <div className="w-14 h-14 rounded-xl overflow-hidden bg-[#E5E5E5] shrink-0 border border-white/10">
            <svg viewBox="0 0 64 64" className="w-full h-full">
                <rect width="64" height="64" fill="#EAEAEA" />
                {/* Open Cardboard Box */}
                <polygon points="14,24 34,16 52,25 32,35" fill="#A47B52" />
                <polygon points="14,24 32,35 32,54 14,43" fill="#C49A6C" />
                <polygon points="52,25 32,35 32,54 52,43" fill="#B2875A" />
                {/* Flaps */}
                <polygon points="14,24 6,18 24,10 34,16" fill="#D5AD80" />
                <polygon points="52,25 60,19 42,10 34,16" fill="#CCA275" />
                {/* Bubble Wrap Inside */}
                <polygon points="18,24 33,18 47,25 32,32" fill="#E2E8F0" stroke="#CBD5E1" strokeWidth="0.8" />
                <circle cx="27" cy="24" r="1.5" fill="#94A3B8" opacity="0.6" />
                <circle cx="33" cy="22" r="1.5" fill="#94A3B8" opacity="0.6" />
                <circle cx="38" cy="25" r="1.5" fill="#94A3B8" opacity="0.6" />
                <circle cx="31" cy="27" r="1.5" fill="#94A3B8" opacity="0.6" />
            </svg>
        </div>
    );
};

/**
 * Illustrated Street-Market Handover Banner for "Check a seller"
 */
export function MarketHandoverBanner() { return (
    <div className="w-full h-44 sm:h-52 rounded-2xl overflow-hidden border border-[#222423] relative bg-[#1E1915]">
        <svg viewBox="0 0 400 180" preserveAspectRatio="xMidYMid slice" className="w-full h-full">
            <defs>
                <linearGradient id="marketWarm" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#2E241B" />
                    <stop offset="50%" stopColor="#4A3828" />
                    <stop offset="100%" stopColor="#1D1A17" />
                </linearGradient>
                <radialGradient id="sunGlow" cx="52%" cy="35%" r="55%">
                    <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.32" />
                    <stop offset="100%" stopColor="#1A1715" stopOpacity="0" />
                </radialGradient>
            </defs>
            <rect width="400" height="180" fill="url(#marketWarm)" />
            <rect width="400" height="180" fill="url(#sunGlow)" />
            {/* Market stalls & background depth */}
            <rect x="0" y="136" width="400" height="44" fill="#171412" />
            <polygon points="0,30 130,52 130,66 0,48" fill="#5C4033" opacity="0.7" />
            <polygon points="270,48 400,26 400,46 270,64" fill="#3B4D3B" opacity="0.65" />
            <rect x="165" y="78" width="76" height="58" rx="4" fill="#2A221C" opacity="0.8" />
            {/* Seller on Left */}
            <g transform="translate(88, 22)">
                <path d="M22,126 L68,126 L62,56 Q44,50 26,56 Z" fill="#2C4257" />
                <line x1="34" y1="56" x2="34" y2="124" stroke="#60A5FA" strokeWidth="1.2" opacity="0.35" />
                <line x1="48" y1="56" x2="48" y2="124" stroke="#60A5FA" strokeWidth="1.2" opacity="0.35" />
                <line x1="25" y1="74" x2="63" y2="74" stroke="#F59E0B" strokeWidth="1" opacity="0.3" />
                <line x1="24" y1="94" x2="65" y2="94" stroke="#F59E0B" strokeWidth="1" opacity="0.3" />
                {/* Head & Headwrap */}
                <circle cx="44" cy="34" r="14" fill="#4A3020" />
                <path d="M28,32 Q32,12 52,16 Q60,24 56,34 Q42,26 28,32 Z" fill="#E5E7EB" />
                {/* Extended Arm */}
                <path d="M56,64 L94,86 L90,95 L50,76 Z" fill="#2C4257" />
            </g>
            {/* Buyer on Right */}
            <g transform="translate(226, 20)">
                <path d="M24,128 L76,128 L72,54 Q48,48 28,54 Z" fill="#D6D3CD" />
                {/* Tote Bag */}
                <path d="M54,68 L84,74 L80,124 L48,120 Z" fill="#C7B9A5" />
                {/* Head & Cap */}
                <circle cx="46" cy="32" r="14" fill="#3D2618" />
                <path d="M32,26 Q46,12 60,26 L22,29 Z" fill="#1F2421" />
                {/* Extended Arm */}
                <path d="M32,64 L-6,86 L-2,95 L38,76 Z" fill="#4A3020" />
            </g>
            {/* Shared Package in Center */}
            <g transform="translate(174, 96)">
                <rect x="0" y="6" width="52" height="24" rx="3" fill="#E5E7EB" stroke="#9CA3AF" strokeWidth="1" />
                <rect x="6" y="14" width="40" height="14" rx="2" fill="#DC2626" opacity="0.85" />
                <line x1="14" y1="14" x2="14" y2="28" stroke="#FFFFFF" strokeWidth="2" />
                <line x1="26" y1="14" x2="26" y2="28" stroke="#FFFFFF" strokeWidth="2" />
                <line x1="38" y1="14" x2="38" y2="28" stroke="#FFFFFF" strokeWidth="2" />
            </g>
        </svg>
    </div>
  );
}

/**
 * Illustrated Portrait Avatars for Ada Nwosu, Kemi Adeyemi, Tunde Okafor, and Yadak Linus
 */
export function PersonAvatar({ person, size = 'md' }: { person: string; size?: 'sm' | 'md' | 'lg' }) {
    const sizeClass =
        size === 'lg'
            ? 'w-16 h-16'
            : size === 'sm'
                ? 'w-7 h-7 text-[11px]'
                : 'w-9 h-9 text-[12px]';

    if (person === 'YL' || person === 'Yadak Linus') {
        return (
            <div
                className={`${sizeClass} rounded-full bg-[#242625] border border-white/10 text-[#F5F6F5] font-bold flex items-center justify-center shrink-0`}
            >
                YL
            </div>
        );
    }

    const palette =
        person === 'Ada Nwosu'
            ? { bg: '#2C3A2F', shirt: '#D4B84A', skin: '#5C3A24', glasses: true }
            : person === 'Kemi Adeyemi'
                ? { bg: '#24343B', shirt: '#38BDF8', skin: '#68422A', glasses: false }
                : { bg: '#2F2A26', shirt: '#E5E7EB', skin: '#4A2E1B', glasses: false };

    return (
        <div
            className={`${sizeClass} rounded-full overflow-hidden shrink-0 border border-white/10`}
            style={{ backgroundColor: palette.bg }}
        >
            <svg viewBox="0 0 64 64" className="w-full h-full">
                <rect width="64" height="64" fill={palette.bg} />
                <path d="M12,64 Q16,44 32,44 Q48,44 52,64 Z" fill={palette.shirt} />
                <circle cx="32" cy="27" r="12" fill={palette.skin} />
                <path d="M20,24 Q22,11 34,13 Q45,14 44,25 Q34,18 20,24 Z" fill="#18181B" />
                {palette.glasses && (
                    <>
                        <circle cx="28" cy="27" r="3.5" fill="none" stroke="#F8FAFC" strokeWidth="1.2" />
                        <circle cx="36" cy="27" r="3.5" fill="none" stroke="#F8FAFC" strokeWidth="1.2" />
                        <line x1="31.5" y1="27" x2="32.5" y2="27" stroke="#F8FAFC" strokeWidth="1.2" />
                    </>
                )}
            </svg>
        </div>
    );
};

