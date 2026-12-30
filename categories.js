'use strict';
// Automatické třídění zboží do skupin podle názvu.
//
// Slova se píšou bez diakritiky a malými písmeny. "jogurt" platí pro každé slovo,
// které tak začíná (jogurtu, jogurty), "=sul" jen pro přesně to slovo.

(function (root) {
  // Pořadí skupin v seznamu, zhruba jako průchod obchodem.
  const CATEGORIES = [
    ['ovoce', 'Ovoce a zelenina'],
    ['pecivo', 'Pečivo'],
    ['maso', 'Maso a ryby'],
    ['uzeniny', 'Uzeniny a lahůdky'],
    ['mlecne', 'Mléčné výrobky a vejce'],
    ['testoviny', 'Těstoviny, rýže a luštěniny'],
    ['trvanlive', 'Trvanlivé potraviny'],
    ['sladke', 'Sladkosti a slané'],
    ['napoje', 'Nápoje'],
    ['mrazene', 'Mražené'],
    ['drogerie', 'Drogerie'],
    ['domacnost', 'Domácnost'],
    ['zvirata', 'Pro zvířata'],
    ['ostatni', 'Ostatní'],
  ];

  // Víceslovné výrazy mají přednost před jednotlivými slovy.
  const PHRASES = {
    zvirata: 'pro ps, pro pej, pro koc, pro kot, pro zvir, pro kral, pro morc, kapsick pro',
    mrazene: 'rybi prst',
    domacnost: 'houbick na, hub na nadob, houba na nadob, houby na nadob, pytl na, pytle do, sacky na, sacky do, papir na pec, pecici pap, potravinov fol',
    drogerie: 'zubni past, zubni kart, ustni vod, toaletni pap, toaletni vod, vlhcen ubrous, prasek na pran, gel na pran, prasek na nadob, tablet do myc, sul do myc, lestidlo do myc, na nadob, na wc, =wc, krem na, olej na telo, detsk olej, tycink do us',
    trvanlive: 'mlet paprik, sladk paprik koren, uzen paprik, mlet kmin, prasek do pec, soda bikarb, jedl sod, kokosov mlek, arasidov masl, oriskov masl, burakov masl, kukuricn lupink, ovesn kas, bramborov kas, tunak v, tunak ve, sardink v, rajcat v plech, fazole v, susen rajc, krajen rajc, loupan rajc, strouhank, instantni nudl, cinsk nudl, vanilkov cuk',
    uzeniny: 'vlassk sal, bramborov sal, okurkov sal, parizsk sal, tresk v maj',
    maso: 'mlet mas',
    pecivo: 'kynut knedl, toustov, slan rohl',
    sladke: 'cukrov vat, slan tycin, musli tyc, protein tyc, proteinov tyc',
    napoje: 'ledov kav, ledov caj, mineral, horka cokolad, hork cokolad',
    ovoce: 'hroznov vin, hrozny =vino, jarni cibul, rajcat sekan, ledov sal, susen ovoc',
  };

  // Na pořadí záleží: první skupina, která sedí, vyhrává. Proto je "džus pomeranč"
  // nápoj a "chipsy paprika" slané, zatímco samotná paprika je zelenina.
  const WORDS = [
    ['zvirata', 'granul, stelivo, kockolit, pamlsk, whiskas, felix, pedigree, psi, kocic'],
    ['mrazene', 'mrazen, zmrzlin, nanuk, pizz, hranolk, kroket'],
    ['drogerie', 'sampon, mydl, kondicioner, sprch, deodorant, antiperspirant, parfem, kartac, holit, ziletk, vlozk, tampon, plenk, plink, ubrousk, kapesnik, praci, avivaz, savo, domestos, =jar, =jaru, cistic, cistici, dezinfekc, odvapnov, osvezovac, =lak, =laky, odlakovac, vatov, vata, naplast, kondom, repelent, opalovac, balzam, persil, ariel, lenor'],
    ['domacnost', 'alobal, uterk, houbick, hadr, smetak, =svicka, =svicky, =svicku, svicek, =baterie, =baterii, baterk, zarovk, zapalk, zapalovac, brcka, kelimk, rukavic, kolick, toner, lepidl, lepic, sacky, pytle'],
    ['napoje', '=voda, =vody, =vodu, dzus, juic, limonad, =cola, =kola, =colu, =kolu, cocacola, kofol, pepsi, fant, sprite, tonic, tonik, sirup, =caj, =caje, caju, =kava, =kavu, =kavy, kafe, kapuc, cappuc, kakao, pivo, piva, =piv, radler, =vino, =vina, prosecc, sekt, vodk, =rum, =rumu, whisk, =gin, =ginu, liker, becherovk, slivovic, =most, =mostu, smoothie, energetak, energy, redbull, mattoni, magnesi, rajec, birell, aperol, cider'],
    ['sladke', 'cokolad, bonbon, susenk, oplatk, zvykack, lizatk, tycink, chips, brambur, lupink, krekr, popcorn, orech, orisk, arasid, burak, mandl, kesu, pistaci, zele, marcipan, nutell, pralink, perni, horalk, tatrank, milk, kinder, keks, piskot, lentilk, krupk'],
    ['trvanlive', 'konzerv, omack, protlak, passat, pesto, kecup, horcic, majonez, tatark, dresink, ocet, octa, olej, =cukr, cukru, mouk, krupic, krupick, =sul, =soli, koren, =pepr, pepre, kmin, oregan, skoric, bujon, vyvar, polevk, dzem, marmelad, povidl, =med, =medu, vlock, musli, cerealie, cornflakes, kase, kasi, pudink, zelatin, drozdi, kvasnic, strouhan, oliv, kapar, steril, nakladan, kompot, prikrm, presnidavk, =testo, sojov, tahini, solamyl, skrob'],
    ['uzeniny', 'sunk, salam, =parky, =parku, parek, klobas, slanin, spek, pastik, jitrnic, jelit, tlacenk, hummus, humus, pomazank, tofu, prosciutt, chorizo, sekan, utopen, bagr, debrecin, spekac, kabanos, anglick'],
    ['mlecne', 'mlek, jogurt, =syr, =syry, =syru, syrec, tvaroh, tvaruzk, smetan, =maslo, =masla, margarin, =rama, =ramu, =hera, =heru, kefir, podmasli, acidofil, eidam, gouda, hermelin, =niva, =nivu, =nivy, mozzarell, parmaz, parmez, balkan, feta, cottage, ricott, mascarpon, zerve, lucin, cedar, cheddar, camembert, vejce, vajic, vajec, =vejec, zakys, termix, pribinac, slehack, halloumi, skyr'],
    ['testoviny', 'testovin, spaget, spagat, penne, fusill, makaron, nudl, kolink, vrtul, lasagn, tagliatel, farfall, gnocch, tortellin, ravioli, ryz, cock, cizrn, kroup, jahly, fazol, hrach, kuskus, bulgur, pohank, quino, tarhon, vretena, jahl, polent, =pasta'],
    ['pecivo', 'chleb, knackebrot, rohlik, housk, baget, veka, toust, tortill, kolac, koblih, vanock, buchta, buchty, zavin, croissant, bulk, dalaman, kaiserk, peciv, ciabatt, knedlik, mazanec, babovk, dort, lavas, =pita, =pity, crois, muffin, donut, sateck'],
    ['maso', 'maso, masa, kure, kuri, kurec, hovez, veprov, telec, krut, kachn, kralik, jehnec, rizk, rizek, steak, stejk, krkovic, panenk, bucek, bucku, =bok, kotlet, zebr, gulas, svickov, stehn, kridl, =jatra, =prsa, burger, =ryba, =ryby, =rybu, =rybi, losos, tunak, treska, tresk, kapr, pstruh, makrel, sardink, sled, krevet, kalamar, filet, =file, pangas, candat, mores'],
    ['ovoce', 'ovoce, zelenin, jabl, hrusk, banan, pomeranc, mandarink, citron, limet, limetk, grep, kiwi, mango, ananas, hrozn, jahod, malin, boruvk, ostruzin, rybiz, angrest, tresn, visn, svestk, merun, brosk, nektarink, meloun, avokad, granatov, kokos, datl, =fik, =fiky, =fiku, rajcat, rajc, okurk, paprik, brambor, batat, mrkev, mrkv, petrzel, celer, cibul, cesnek, cesnk, porek, salat, rukol, spenat, polnic, kapust, zeli, kvetak, brokolic, cuket, lilek, redkv, redkvick, kedlub, dyne, dyni, hokkaid, zampion, houby, hub, hliv, kukuric, hrask, chrest, artycok, repa, repu, zazvor, bazalk, pazitk, kopr, koriandr, =mata, =matu, bylink, chilli, rozink, brusink'],
  ];

  const normalize = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  const split = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

  const phraseRules = Object.entries(PHRASES).flatMap(([cat, text]) => split(text).map((p) => [cat, p.split(' ')]));
  const wordRules = WORDS.map(([cat, text]) => [cat, split(text)]);
  // "jahodový", "máslové": přídavné jméno jen upřesňuje, rozhoduje podstatné jméno.
  const ADJECTIVE = /.ov(y|a|e|eho|ou|ych)$/;

  const fits = (word, key) => (key[0] === '=' ? word === key.slice(1) : word.startsWith(key));

  function findWord(words) {
    for (const [cat, keys] of wordRules) {
      if (words.some((w) => keys.some((k) => fits(w, k)))) return cat;
    }
    return null;
  }

  function categorize(name) {
    const words = normalize(name).split(' ');
    for (const [cat, parts] of phraseRules) {
      if (words.some((_, i) => i + parts.length <= words.length && parts.every((p, j) => fits(words[i + j], p)))) return cat;
    }
    return findWord(words.filter((w) => !ADJECTIVE.test(w))) || findWord(words) || 'ostatni';
  }

  const api = { CATEGORIES, categorize, normalize };
  if (typeof module !== 'undefined') module.exports = api; else root.KosikCategories = api;
})(this);
