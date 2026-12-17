import { register } from 'node:module';

register(new URL('./runner-cause-load.mjs', import.meta.url), import.meta.url);
