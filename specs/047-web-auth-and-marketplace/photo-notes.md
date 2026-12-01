# Photo-change diagnosis (US2)

No browser was available, so this is from reading the code (T006/T007). The owner should confirm on a real edit.

Causes found and fixed:

1. **Nothing on the web ever showed a listing's photos.** Browse rows and "My listings" had no picture, so a photo change was invisible even when it worked. Fixed by US6 (photos in rows and on a listing page).
2. **"Current photos" went stale after a save.** New photos were attached after the PATCH but the form's list was never re-read, and they did not count toward the 20-photo limit, so the picker allowed picks the server then refused one by one. Fixed: the list is refreshed after attaching (`refreshExistingMedia`), and `MediaPicker` takes `reserved` (existing photo count).
3. **Silent failure.** A save refused for any reason other than a stale version, "not editable", job offers or expiry ended with a stopped spinner and no message. Fixed: `saveFailed` message (en/de).
4. **Server: removing photos left a hole the next attach could not use.** `attachMedia` picked `max(position) + 1`, so a listing with fewer than 20 photos but a photo at position 19 refused a new one. Fixed: the lowest free slot is used once the top is reached.

Not reproduced: a request-level failure (CSRF, 4xx on `POST /media`). If the problem remains, record the failing request in the Network tab here.
