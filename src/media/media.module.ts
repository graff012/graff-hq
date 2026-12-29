import { Module } from '@nestjs/common';
import {
  LocalYoutubeAudioRunner,
  YOUTUBE_AUDIO_RUNNER,
} from './youtube-runner.js';
import { YoutubeAudioService } from './youtube-audio.js';
import { LocalXVideoRunner, X_VIDEO_RUNNER } from './x-video-runner.js';
import { XVideoService } from './x-video.js';

@Module({
  providers: [
    LocalYoutubeAudioRunner,
    { provide: YOUTUBE_AUDIO_RUNNER, useExisting: LocalYoutubeAudioRunner },
    YoutubeAudioService,
    LocalXVideoRunner,
    { provide: X_VIDEO_RUNNER, useExisting: LocalXVideoRunner },
    XVideoService,
  ],
  exports: [
    YoutubeAudioService,
    YOUTUBE_AUDIO_RUNNER,
    XVideoService,
    X_VIDEO_RUNNER,
  ],
})
export class MediaModule {}
