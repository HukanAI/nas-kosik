# Náš košík

Společný nákupní seznam pro iPhone i Android. Webová aplikace na GitHub Pages, data v Supabase.
Nahoře se přepíná mezi **Košíkem** (společný seznam) a **Slevami** (hlídání akcí, každý telefon zvlášť).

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
- Při úpravě souborů aplikace zvyš `VERSION` v [sw.js](sw.js) a číslo `?v=` v [index.html](index.html)
  i [slevy/index.html](slevy/index.html),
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

## Slevy

Hlídá akce na vybrané potraviny a drogerii v Karviné a okolí a ráno pošle upozornění na nové.
Aplikace je ve složce `slevy`, používá stejný [config.js](config.js) a stejný projekt Supabase.
Její tabulky a funkce začínají `slevy_` a nákupního seznamu se netýkají.

### Zprovoznění slev

1. V Supabase vlož do **SQL Editoru** celý soubor [supabase/slevy.sql](supabase/slevy.sql) a spusť ho.
   Varování o „destructive operations“ potvrď, data košíku se nezmění.
2. V **Edge Functions** vytvoř v editoru funkci s názvem přesně `slevy`, vlož do ní celý soubor
   [supabase/functions/slevy/index.ts](supabase/functions/slevy/index.ts) a dej **Deploy**.
3. V nastavení funkce vypni **Verify JWT**. Funkce si oprávnění ověřuje sama.
4. V telefonu přepni na **Slevy**, přidej zboží a v nastavení slev zapni upozornění.
   Na iPhonu fungují jen v aplikaci přidané na plochu.

### Dobré vědět o slevách

- Slevy se prověřují jednou denně ráno, zhruba mezi 6. a 9. hodinou (v létě o hodinu později).
  Všechny nové akce přijdou v jedné zprávě. Akce, které platily už při přidání zboží, se neoznamují.
- Akce jsou seřazené podle ceny za kg, litr nebo kus, ne podle ceny balení.
- Hledaná slova musí být v názvu nebo poznámce akce. Kdyby toho bylo málo, zapni u zboží
  „Hlídat i podobné“, kdyby moc, vypiš slova, která se mají vynechat.
- „V okolí“ určuje Kupi.cz a jeho okruh je širší, některé řetězce tak mohou mít nejbližší pobočku
  až v Ostravě. Obchody, kam nejezdíš, vypni v Nastavení.
- Data se čtou z webových stránek Kupi.cz. Když web změní podobu, přestane hledání fungovat a aplikace
  napíše, že Kupi.cz neodpovídá správně. Opravuje se část „čtení Kupi.cz“ v `index.ts`.
- Seznam je svázaný s telefonem. Po smazání aplikace nebo dat prohlížeče se k němu nejde vrátit.
- Limity: 40 položek a 60 nových hledání denně na telefon, nejvýš 100 telefonů.
- Denní kontrolu ověříš v SQL Editoru: první příkaz ji spustí hned, druhý (asi po minutě) ukáže výsledek.
  Stav 200 znamená, že proběhla.

  ```sql
  select public.slevy_tick();
  ```

  ```sql
  select status_code, content, error_msg from net._http_response order by created desc limit 1;
  ```

- Čtení Kupi.cz ověříš příkazem `node test/cteni.mjs`.
- Jiné město: konstanta `LOCALITY` v `index.ts` (hodnoty jsou v cookies Kupi.cz po výběru města)
  a název města v kontrole hned pod ní, ve funkci `searchKupi`.
