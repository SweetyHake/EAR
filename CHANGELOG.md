# Changelog

## 14.6.1

- Fix volume and normalization clamping for NaN, Infinity, and negative values
- Clean up preview audio sources and ignore stale ended/error events
- Fix radio index wrapping and music player fade timing
- Support custom cursor CSS variable `var(--cursor-pointer, pointer)` in styles

## 14.6.0

- Add smooth track edge fade-in and fade-out duration setting (`FadeDuration`)
- Migrate core audio and radio wrappers to `libWrapper` and declare `lib-wrapper` as a required dependency
- Refine music player, radio engine, name hiding, and Russian/English localizations
