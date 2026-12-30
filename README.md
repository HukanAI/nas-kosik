# Náš košík

Společný nákupní seznam pro iPhone i Android. Webová aplikace na GitHub Pages, data v Supabase.

## Zprovoznění

### 1. Databáze (Supabase)

1. Na [supabase.com](https://supabase.com/dashboard) založ nový projekt, region zvol v Evropě.
2. Otevři **SQL Editor**, vlož celý obsah souboru [supabase/schema.sql](supabase/schema.sql) a spusť ho.
3. Ve výsledku se ukáže `tajny_kod`. Ulož si ho. Nepatří do repozitáře.
   Když ho ztratíš, spusť skript znovu: kód zobrazí a data nezmění.

### 2. Propojení

Do [config.js](config.js) doplň dva údaje z nastavení projektu v Supabase:

- `url`: adresa projektu, např. `https://abcdefgh.supabase.co`
- `key`: **Publishable key** (začíná `sb_publishable_`), případně starší klíč `anon`

Oba údaje jsou veřejné. Klíč `secret` ani `service_role` sem nikdy nedávej.

### 3. Zveřejnění (GitHub Pages)

V repozitáři otevři **Settings > Pages**, jako zdroj zvol větev `main` a složku `/ (root)`.
U bezplatného účtu GitHub musí být repozitář veřejný. Nákupní seznam v něm není.

### 4. Telefony

- **iPhone:** otevři adresu v Safari, **Sdílet > Přidat na plochu**. Kód zadej až v aplikaci
  spuštěné z plochy, protože si ho pamatuje odděleně od Safari.
- **Android:** otevři adresu v Chromu, nabídka **⋮ > Přidat na plochu**, a zadej kód.

## Dobré vědět

- Změny z druhého telefonu se u otevřené aplikace objeví zhruba do 4 sekund.
- Bez signálu se aplikace otevře s posledním načteným seznamem. Změny si telefon uloží
  a odešle je, až bude aplikace otevřená a připojená. Poprvé je potřeba ji otevřít s internetem.
- Ikona slunce nahoře zapne nezhasínající displej. Po 15 minutách bez dotyku se displej uvolní.
- Po odškrtnutí nebo smazání jde akci 8 sekund vrátit tlačítkem „Vrátit zpět“.
- Při úpravě souborů aplikace zvyš `VERSION` v [sw.js](sw.js) a číslo `?v=` v [index.html](index.html),
  jinak telefony zůstanou u staré verze.
- Cena je za 1 ks, balení, kg nebo litr. U gramů se zadává cena za 1 kg.
- Zboží se třídí do skupin podle názvu, pravidla jsou v [categories.js](categories.js).
  Špatnou skupinu opravíš v úpravě položky a aplikace si ji zapamatuje pro oba telefony.
- Kdo zná tajný kód, může seznam číst i měnit.
- Bezplatný projekt Supabase se po delší nečinnosti (asi týden) může pozastavit.
  Data zůstanou, projekt se obnoví tlačítkem v administraci Supabase.

### Změna tajného kódu

V SQL Editoru spusť následující příkaz a pak kód zadejte na obou telefonech znovu:

```sql
update public.lists set code = substr(md5(gen_random_uuid()::text), 1, 16)
returning regexp_replace(code, '(.{4})(?=.)', '\1-', 'g') as tajny_kod;
```
