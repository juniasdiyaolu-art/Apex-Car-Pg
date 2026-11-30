# LocalDrop Native Android App (Android 10+ / API 29+)

## Requirements
- Android Studio Ladybug or newer (JDK 17)
- Target device: Android 10+ smartphone

## Key Capabilities
- Requests scoped media permissions (`READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`, `READ_MEDIA_IMAGES` on Android 13+, `READ_EXTERNAL_STORAGE` on Android 10–12).
- Uses Android's native Storage Access Framework (`ActivityResultContracts.OpenMultipleDocuments`) to select multiple videos, audio files, images, and documents at original quality without compression.
- Streams files in 64KB chunks via OkHttp `RequestBody` to keep phone and PC memory low.
- Saves files received from Windows PC directly into `Downloads/LocalDrop` via `MediaStore`.
