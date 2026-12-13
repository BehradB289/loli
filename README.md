# لونا — مجری و راهنمای هوشمند سه‌بعدی فارسی

سامانه تعاملی مجری سه‌بعدی فارسی (**لونا / Luna**) با رابط شیشه‌ای فضایی (Spatial Obsidian & Liquid Glass)، همگام‌سازی زنده لب با مدل‌های VRM، پایگاه دانش خودکار در گیت‌هاب و آماده استقرار مستقیم روی **Cloudflare Pages**.

## استقرار روی Cloudflare (Workers & Pages)

1. مخزن گیت‌هاب خود را در پنل **Cloudflare Workers & Pages** متصل کنید.
2. تنظیمات ساخت و استقرار را به شکل زیر بگذارید (مقادیر پیش‌فرض کلادفلر):
   - **Build command:** `bun run build` یا `npm run build`
   - **Deploy command:** `npx wrangler deploy`
3. در بخش **Settings > Variables and Secrets** متغیرهای زیر را ثبت کنید:
   - `GEMINI_API_KEY`: کلید Google AI Studio (برای تولید صدای فارسی `Leda` و تشخیص گفتار `gemini-3.5-flash-lite`)
   - `LLM_BASE_URL`: آدرس سرور مدل زبانی (پیش‌فرض: `http://16.192.220.89:20128/v1`)
   - `LLM_API_KEY`: کلید دسترسی سرور 9Router
   - `LLM_MODEL`: نام مدل (پیش‌فرض: `b2-reader-combo`)

## افزودن مدل سه‌بعدی VRM

فایل مدل سه‌بعدی شخصیت خود را با نام `avatar.vrm` (یا نسخه تبدیل‌شده `avatar.glb`) داخل پوشه `public/` قرار دهید:

```text
public/avatar.vrm
```

پس از بارگذاری، سیستم به صورت خودکار استخوان‌های دست را از حالت T-Pose خارج می‌کند، کادر دوربین را با فضای مناسب بالای گوش‌های گربه‌ای تنظیم می‌کند و تمامی blendshapeهای لب، چشمک و لبخند را شناسایی و متصل می‌نماید.

## آموزش اطلاعات جدید (پایگاه دانش خودکار)

فایل‌های `.pdf`، `.docx`، `.md` یا `.txt` خود را در پوشه `knowledge/` قرار دهید و در صورت نیاز آدرس وب‌سایت‌ها را در `knowledge/links.txt` اضافه کنید. با هر بار اجرای `npm run build`، اسکریپت `scripts/build-knowledge.mjs` به صورت خودکار فایل `public/knowledge-index.json` را به‌روزرسانی می‌کند.

## ویرایش شخصیت و ویترین بدون کدنویسی

- **`public/character.json`**: ویرایش نام، پیام خوش‌آمدگویی، لحن پاسخ‌گویی، تنظیمات اکولایزر صدا (`audioDsp`) و تنظیمات تشخیص گفتار (`stt`).
- **`public/items.json`**: افزودن یا ویرایش کارت‌های ویترین (شامل عنوان، خلاصه، نکات کلیدی، رنگ تاکید، تصویر اختیاری `imageUrl` و دکمه لینک `actionLabel` / `actionUrl`).
