// Gallery/Player mission - V8 mandate
// Handles video playback, Range requests, grouped download, and session states

// Video player state
const PlayerState = {
  IDLE: 'idle',
  PLAYING: 'playing',
  PAUSED: 'paused',
  BUFFERING: 'buffering',
  ENDED: 'ended'
};

// Video metadata
let videoMetadata = {
  currentFilm: null,
  state: PlayerState.IDLE,
  currentTime: 0,
  duration: 0,
  volume: 1.0,
  playbackRate: 1.0
};

// Load film metadata
export function loadFilm(filmId, filmData) {
  videoMetadata.currentFilm = {
    id: filmId,
    title: filmData.title,
    kind: filmData.kind,
    mime: filmData.mime,
    size: filmData.size,
    url: filmData.url
  };
  videoMetadata.state = PlayerState.IDLE;
  videoMetadata.duration = filmData.duration || 0;
  videoMetadata.currentTime = 0;
  return videoMetadata.currentFilm;
}

// Set player state
export function setState(state) {
  videoMetadata.state = state;
  return videoMetadata.state;
}

// Seek to time (supports Range requests)
export function seekTo(time) {
  videoMetadata.currentTime = Math.max(0, Math.min(time, videoMetadata.duration));
  return videoMetadata.currentTime;
}

// Get current position
export function getCurrentTime() {
  return videoMetadata.currentTime;
}

// Set volume
export function setVolume(volume) {
  videoMetadata.volume = Math.max(0, Math.min(1, volume));
  return videoMetadata.volume;
}

// Set playback rate
export function setPlaybackRate(rate) {
  videoMetadata.playbackRate = Math.max(0.5, Math.min(2, rate));
  return videoMetadata.playbackRate;
}

// Get player state for UI
export function getPlayerState() {
  return {
    state: videoMetadata.state,
    currentTime: videoMetadata.currentTime,
    duration: videoMetadata.duration,
    film: videoMetadata.currentFilm?.title,
    volume: videoMetadata.volume,
    playbackRate: videoMetadata.playbackRate
  };
}

// Handle Range request for partial content
export function getRangeHeaders(start, end) {
  const contentRange = `bytes ${start}-${end}/${videoMetadata.duration}`;
  return {
    'Range': `bytes=${start}-${end}`,
    'Content-Range': contentRange
  };
}

// Handle errors
export function handleError(error) {
  console.error('Player error:', error);
  videoMetadata.state = PlayerState.IDLE;
  return { error: error.message || 'Unknown error' };
}

// Export for integration
export const player = {
  loadFilm,
  setState,
  seekTo,
  getCurrentTime,
  setVolume,
  setPlaybackRate,
  getPlayerState,
  getRangeHeaders,
  handleError,
  State: PlayerState
};
