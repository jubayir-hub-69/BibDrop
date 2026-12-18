import { ExternalLink, Play } from 'lucide-react';
import { useState } from 'react';
import { WALKTHROUGH_CHAPTERS, WALKTHROUGH_VIDEO } from './docs-data';

export function WalkthroughVideoPlayer() {
  const [isPlaying, setIsPlaying] = useState(false);
  const [activeStartSeconds, setActiveStartSeconds] = useState(0);
  const [playerNonce, setPlayerNonce] = useState(0);
  const [posterSrc, setPosterSrc] = useState<string>(WALKTHROUGH_VIDEO.posterMaxResUrl);

  function startInlineAt(seconds: number): void {
    setActiveStartSeconds(seconds);
    setIsPlaying(true);
    setPlayerNonce((n) => n + 1);
  }

  const embedSrc = `${WALKTHROUGH_VIDEO.embedBaseUrl}?autoplay=1&rel=0&modestbranding=1${
    activeStartSeconds > 0 ? `&start=${activeStartSeconds}` : ''
  }`;

  return (
    <div className="docs-interactive-surface docs-video-surface">
      <div className="docs-surface-toolbar">
        <div className="wire-step-heading">
          <span className="wire-step-badge mono">{WALKTHROUGH_VIDEO.durationLabel}</span>
          <span className="docs-surface-title">{WALKTHROUGH_VIDEO.title}</span>
          <span className="wire-phase-chip mono">{WALKTHROUGH_VIDEO.qualityLabel}</span>
        </div>

        <a
          href={WALKTHROUGH_VIDEO.watchUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-ghost btn-sm"
        >
          <span>Watch on YouTube</span>
          <ExternalLink size={13} aria-hidden="true" />
        </a>
      </div>

      <figure className="docs-video-figure">
        <div className="docs-video-stage">
          {isPlaying ? (
            <iframe
              key={playerNonce}
              className="docs-video-iframe"
              src={embedSrc}
              title={WALKTHROUGH_VIDEO.iframeTitle}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin"
              allowFullScreen
            />
          ) : (
            <button
              type="button"
              className="docs-video-facade"
              onClick={() => startInlineAt(0)}
              aria-label={`Play ${WALKTHROUGH_VIDEO.title} (${WALKTHROUGH_VIDEO.durationLabel}) inline`}
            >
              <img
                className="docs-video-poster"
                src={posterSrc}
                alt="BibDrop live CKB Pudge testnet walkthrough video preview frame"
                width={1280}
                height={720}
                loading="eager"
                onError={() => {
                  if (posterSrc !== WALKTHROUGH_VIDEO.posterFallbackUrl) {
                    setPosterSrc(WALKTHROUGH_VIDEO.posterFallbackUrl);
                  }
                }}
              />
              <span className="docs-video-scrim" aria-hidden="true" />
              <span className="docs-video-play-ring" aria-hidden="true">
                <Play size={26} fill="currentColor" strokeWidth={1.75} />
              </span>
              <span className="docs-video-facade-bar">
                <span className="docs-video-facade-badge mono">INLINE PLAYER</span>
                <span className="docs-video-facade-hint">
                  Tap to play directly in Docs ({WALKTHROUGH_VIDEO.durationLabel})
                </span>
              </span>
            </button>
          )}
        </div>

        <figcaption className="docs-video-caption">
          <div className="docs-video-chapters-head">
            <span className="docs-video-chapters-label mono">CHAPTER JUMP (PLAYS INLINE)</span>
            <span className="text-xs text-muted">
              Captured live on <code className="mono">bibdrop.vercel.app</code> with real CKB Pudge
              Fiber <code className="mono">v0.10.1</code> settlement
            </span>
          </div>

          <div className="docs-video-chapters" role="group" aria-label="Video chapters">
            {WALKTHROUGH_CHAPTERS.map((chapter) => {
              const isCurrent = isPlaying && activeStartSeconds === chapter.startSeconds;
              return (
                <button
                  key={chapter.startSeconds}
                  type="button"
                  className="docs-chapter-btn"
                  aria-pressed={isCurrent}
                  onClick={() => startInlineAt(chapter.startSeconds)}
                >
                  <span className="docs-chapter-time mono tnum">{chapter.timeLabel}</span>
                  <span className="docs-chapter-title">{chapter.label}</span>
                </button>
              );
            })}
          </div>
        </figcaption>
      </figure>
    </div>
  );
}
