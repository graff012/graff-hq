import { Module } from '@nestjs/common';
import {
  LocalYoutubeAudioRunner,
  YOUTUBE_AUDIO_RUNNER,
} from './youtube-runner.js';
import { YoutubeAudioService } from './youtube-audio.js';

@Module({
  providers: [
    LocalYoutubeAudioRunner,
    { provide: YOUTUBE_AUDIO_RUNNER, useExisting: LocalYoutubeAudioRunner },
    YoutubeAudioService,
  ],
  exports: [YoutubeAudioService, YOUTUBE_AUDIO_RUNNER],
})
export class MediaModule {}
