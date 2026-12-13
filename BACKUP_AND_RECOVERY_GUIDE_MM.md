# Kala POS — Backup နှင့် Recovery လမ်းညွှန်

## ပါဝင်သော ကာကွယ်မှုများ

1. **Manual Full Backup** — Store Settings မှ JSON ဖိုင်ကို Download လုပ်နိုင်သည်။
2. **Automatic Local Backup** — Server စတင်ချိန်တွင်နှင့် နောက်ဆုံး snapshot မှ 24 နာရီကျော်လျှင် အလိုအလျောက် ဖန်တီးသည်။
3. **Retention** — `.data/backups/` ထဲတွင် နောက်ဆုံး automatic snapshot 30 ခုကို ထိန်းသိမ်းသည်။
4. **Integrity** — Backup JSON တွင် SHA-256 checksum ပါဝင်ပြီး Restore မလုပ်မီ စစ်ဆေးသည်။
5. **Pre-restore Safety Copy** — Restore မလုပ်မီ လက်ရှိ `.data/kala-pos-db.json` ကို timestamp ပါသော safety copy အဖြစ် သိမ်းသည်။
6. **Atomic database write** — Database update ကို temporary file သို့ အရင်ရေးပြီး JSON ပြန်ဖတ်စစ်ဆေးပြီးမှ live file အစားထိုးသည်။
7. **Corruption protection** — Database ဖတ်မရလျှင် demo/seed database ဖြင့် မအစားထိုးတော့ပါ။ ပျက်နေသောဖိုင်ကို `.corrupt-*` အမည်ဖြင့် ထိန်းသိမ်းပြီး server startup ကို error ဖြင့် ရပ်တန့်စေသည်။

## Windows တွင် စတင်အသုံးပြုရန်

1. Node.js 20+ LTS တပ်ဆင်ပါ။
2. `INSTALL_WINDOWS.bat` ကို run ပါ။
3. `START_WINDOWS.bat` ကို run ပါ။
4. Browser တွင် `http://localhost:3000` ဖွင့်ပါ။

## Data ဘယ်မှာရှိသလဲ

- Main database: `.data/kala-pos-db.json`
- App display name: `.data/app-settings.json`
- Automatic backups: `.data/backups/auto-*.json`
- Restore မတိုင်မီ safety copies: `.data/pre-restore-*.json`
- Corruption quarantine: `.data/kala-pos-db.json.corrupt-*`

`.data` သည် source ZIP ထဲတွင် မပါဝင်ပါ။ App ကို အမှန်တကယ် run လုပ်ပြီးမှ ဖန်တီးမည်။ Backup အားလုံးကို computer တစ်လုံးတည်းတွင်သာ မထားပါနှင့်။ USB drive သို့မဟုတ် အခြား encrypted storage တစ်ခုသို့ အနည်းဆုံး တစ်စုံ ထပ်မံကူးယူထားပါ။

## Restore လုပ်ရာတွင်

1. လက်ရှိ app ကို ရပ်ပါ (သို့မဟုတ် Store Settings မှ Restore ကိုသုံးပါ)။
2. Backup JSON ကို သီးခြား copy တစ်ခုထားပါ။
3. Store Settings → Application Name & Data Backup → Restore Backup ကို ရွေးပါ။
4. Checksum မှန်ကန်ပြီး safety copy အောင်မြင်မှသာ Restore ပြီးဆုံးမည်။
5. Restore ပြီးနောက် ပြန်လည် Login ဝင်၍ အရောင်း၊ ပစ္စည်း၊ လက်ကျန်နှင့် ဝန်ထမ်းစာရင်းကို စစ်ဆေးပါ။

## အရေးကြီးသော ကန့်သတ်ချက်

Automatic backup သည် server ၏ local disk ပေါ်တွင်သာ သိမ်းသည်။ Disk ပျက်ခြင်း၊ စက်ပျောက်ခြင်း၊ ransomware ဖြစ်ခြင်းတို့မှ ကာကွယ်ရန် off-device backup လိုအပ်သည်။ Scheduled cloud backup, encryption-at-rest, backup restore drill နှင့် production deployment validation တို့ကို မထည့်သွင်းရသေးပါ။ Full backup တွင် ဝန်ထမ်း account နှင့် password hash များ ပါဝင်နိုင်သဖြင့် လုံခြုံစွာ သိမ်းဆည်းပါ။
