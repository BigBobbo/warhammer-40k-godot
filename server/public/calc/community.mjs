// Community models: Tabletop Simulator Workshop items made by players, offered per army in 🧩 Models
// (mymodels.mjs). The app keeps only each item's Workshop id and title: when a player looks one up, its save and
// models download from Steam straight to that browser and are kept there (My models). Nothing of them is stored in
// this repository or served by the app. Chosen with a survey of the Workshop (most of the army's datasheets matched
// by whole models; files on Steam's own servers, which browsers may download; 10th/11th edition items first).
//
// An entry: { id, title, fix?: { "<model name in the save>": "<datasheet>" | "" } }: fix gives a model the matcher
// misses or gets wrong (an old unit name, "Terminator Captain") its datasheet, or ("") none (a wrong match, or a model
// whose files a browser cannot download, when another in the item is that datasheet). Each item and fix was
// checked against the item's save: the model is in it, whole (no asset bundle part), and the matcher alone does not
// give it that datasheet. An army's first item covers most of its datasheets. Armies that use another's datasheets
// (the Space Marine chapters) also get its items.
import { matchFixed } from './tts.mjs';

export const COMMUNITY = {
  'adepta-sororitas': [
    { id: '3246513638', title: 'The Adepta Sororitas 10e ALL MODELS AND DATASHEETS (Pre Codex)', fix: {
      'Rhino - Sisters Of Battle': 'Sororitas Rhino',
      'Battle Sisters w/ Artificer-crafted Stormbolter': 'Battle Sisters Squad',
      'Battle Sister w/ Simulacrum Imperialis': 'Battle Sisters Squad',
      'Retributor Superior': 'Retributor Squad',
      'Immolator w/ Twin heavy bolters': 'Immolator',
      'Intranzia Fraye - Dogmata Superior': 'Intranzia Fraye',
      'Ephrael Stern': 'Daemonifuge',
    } },
    { id: '3285145624', title: "Seaborne's Sisters Of Battle Collection", fix: {
      'Zephyrim Superior - Bolt Pistol + Power Sword': 'Zephyrim Squad',
    } },
  ],
  'adeptus-astartes': [
    { id: '3292114185', title: "Seaborne's Ultramarines Collections", fix: {
      'Ultramarines Horus Heresy era Rhino': 'Rhino',
      'Impulsor w/Shield Dome': 'Impulsor',
      'Invader ATV w/Onslaught Gatling Cannon': 'Invader ATVs',
      'Astraeus Super Heavy Tank': 'Astraeus',
      'Repulsor w/Gatling Cannon and Lascannons': 'Repulsor',
      'Dreadnought - Combat Weapon & Twin Lascannon': 'Dreadnought',
      'Librarian Terminator 2/2 Force Sword/Stormbolter': 'Librarian in Terminator Armour',
      'Terminator Librarian': 'Librarian in Terminator Armour',
      'Terminator Chaplain': 'Chaplain in Terminator Armour',
    } },
    { id: '3297379814', title: "Ultramarine's ALMOST every unit and Datasheet 10E", fix: {
      'Razorback - Twin Lascannon': 'Razorback',
      '8/8 Dreadnought w/ Close combat weapon & Twin Lascannon': 'Dreadnought',
    } },
  ],
  'adeptus-custodes': [
    { id: '3320481953', title: 'The Adeptus Custodes 10e ALL MODELS AND DATASHEETS POST CODEX', fix: {
      'Null Maiden Rhino': 'Anathema Psykana Rhino',
    } },
    { id: '3537545650', title: '40K Custodes Model listing with Datasheet', fix: {
      'Saggitarum Guard': 'Sagittarum Custodians',
      'Saggitarium Guard': 'Sagittarum Custodians',
      'Null-Maiden Rhino': 'Anathema Psykana Rhino',
      'Captain-General Trajann Valoris': 'Trajann Valoris',
      'Agamatus Jetbike': 'Agamatus Custodians',
      'pallas grav-attack photoscan (2022-02-02) without scanned basing material': 'Pallas Grav-Attack',
    } },
  ],
  'adeptus-mechanicus': [
    { id: '3295486846', title: "Seaborne's Adeptus Mechanicus Collection", fix: {
      '2/2 Pteraxii Skystalkers': '',
      'Pteraxii Sterylizor': '',
    } },
    { id: '3344204356', title: 'The Adeptus Mechanicus 10e ALL MODELS AND DATASHEETS POST CODEX' },
  ],
  'aeldari': [
    { id: '2990698338', title: 'Warhammer 40k Battleforge Aeldari [PH]', fix: {
      'Warrior w/ Rifle': '',
      'Warrior w/ Power Sword': '',
      'Warrior 1': 'Corsair Voidscarred',
      'Warrior 2': 'Corsair Voidscarred',
      'Warrior 3': 'Corsair Voidscarred',
      'Warrior 4': 'Corsair Voidscarred',
      'Corsair Eldritch Raiders Wave Serpent / 2x AMLS/Starcannons + Twin-Linked Shuriken': 'Wave Serpent',
      'Starwevaer': 'Starweaver',
      'Saim-Hann Wraithknight w/ Sucnannon, 2x Starcannon, Scattershield.': 'Wraithknight',
      'Maugan Ra, The Harvester of Souls': 'Maugan Ra',
      "Farseer (Kal'raktri)": 'Farseer',
      'Windriders with Shuriken cannon [Biel-tan]': 'Windriders',
      "Spiritseer (Kal'raktri)": 'Spiritseer',
      'Jain Zar, The Storm of Silence': 'Jain Zar',
      'Lhykis, Whispering Web': 'Lhykhis',
      'Fuegan, The Burning Lance': 'Fuegan',
      'Asurmen, Hand of Asuryan': 'Asurmen',
      'Voidweaver (Prism)': 'Voidweaver',
      'Troupe Player (Blade + Shuriken Pistol)': 'Troupe',
      'Shadowseer (Neuro)': 'Shadowseer',
      'Swooping Hawk Exarch PW + Sun pistol': 'Swooping Hawks',
    } },
    { id: '3349397578', title: 'The Aeldari 10e ALMOST ALL MODELS AND DATASHEETS POST CODEX', fix: {
      'Harlequin Troupe': 'Troupe',
      'Lead Player': 'Troupe',
      'Pheonix Lord Lhykhis': 'Lhykhis',
      'Pheonix Lord Fuegan': 'Fuegan',
      'Pheonix Lord Baharroth': 'Baharroth',
      'Saim-Hann Wraithknight': 'Wraithknight',
      'Fate Dealer': 'Corsair Voidscarred',
      'Kurnite Hunter': 'Corsair Voidscarred',
      'Wayseeker': 'Corsair Voidscarred',
      'Shade Runner': 'Corsair Voidscarred',
      'Soul Weaver': 'Corsair Voidscarred',
    } },
    { id: '2480792578', title: 'Eldar Units + Cards', fix: {
      'Weapon Platform Bright Lance': '',
      'Farseer on Jetbike': 'Farseer Skyrunner',
      'Warlock on Jetbike': 'Warlock Skyrunners',
      'Wraithbalde Ghost Swords 2': 'Wraithblades',
    } },
  ],
  'agents-of-the-imperium': [
    { id: '3350501989', title: 'The Agents of the Imperium 10e ALMOST ALL MODELS AND DATASHEETS POST CODEX', fix: {
      'Ordo Xenos Lord Inquisitor Kyria Draxus': 'Inquisitor Draxus',
      'Subductor w/ Arbites shotpistol & shock maul': 'Subductor Squad',
      'Proctor-Subductor w/ Arbites shotpistol & shock maul': 'Subductor Squad',
      'Exaction vigilante w/ excruciator maul': 'Exaction Squad',
      'Proctor Exactant': 'Exaction Squad',
      'Proctor Vigilant': 'Vigilant Squad',
      'Vigilante w/ Arbites combat shotgun': 'Vigilant Squad',
      'Elucia Vhane': 'Rogue Trader Entourage',
      'Navis Sergeant-At-Arms': 'Imperial Navy Breachers',
      'Navis Armsman w/ Navis Shotgun': 'Imperial Navy Breachers',
      'Inquisitorial Acolyte': 'Inquisitorial Agents',
      'Deathwatch Veterans': 'Deathwatch Kill Team',
      'Immolator w/ Twin heavy bolters': 'Sisters of Battle Immolator',
    } },
  ],
  'astra-militarum': [
    { id: '3287097754', title: "Seaborne's Astra Militarum Collection", fix: {
      'Colonel-Commissar Ibram Gaunt': 'Gaunt’s Ghosts',
      'Colonel CoIm Corbec': 'Gaunt’s Ghosts',
      'Scout Sergeant Oan Mkoll': 'Gaunt’s Ghosts',
      'Trooper ‘Try Again’ Bragg': 'Gaunt’s Ghosts',
      'Master Sniper Hlaine Larkin': 'Gaunt’s Ghosts',
      'Major Elim Rawne': 'Gaunt’s Ghosts',
      'Regimental Enginseer': 'Tech-Priest Enginseer',
      'Tempestor Prime': 'Militarum Tempestus Command Squad',
      'bullgryn grenadier gauntlet with bruteshield': 'Bullgryn Squad',
    } },
    { id: '3346490218', title: 'The Astra Militarum 10e ALL MODELS AND DATASHEETS PRE CODEX', fix: {
      'Regimental Enginseer': 'Tech-Priest Enginseer',
      'Tempestor Prime': 'Militarum Tempestus Command Squad',
      'Heavy mortar': 'Artillery Team',
    } },
  ],
  'black-templars': [
    { id: '3285101488', title: "Seaborne's Black Templars Collection", fix: {
      'Redemptor Dreadnought w/ Heavy Onslaught Gatling Cannon': 'Redemptor Dreadnought',
      'Desolator w/ Superkrak Rocket Launcher': 'Desolation Squad',
      'Hellbalsters': 'Hellblaster Squad',
      'Terminator Captain with Power Fist': 'Captain in Terminator Armour',
      'Terminator Captain': 'Captain in Terminator Armour',
      'Primaris Captain w/Power Sword and Auto Bolt Rifle': 'Captain',
      'Invader ATV w/Onslaught Gatling Cannon': 'Invader ATVs',
      'Repulsor w/Gatling Cannon and Lascannons': 'Repulsor',
      'Repulsor Executioner w/Heavy Laser Destructor': 'Repulsor Executioner',
      'Predator Las': 'Predator Annihilator',
      'Predator Autocannon': 'Predator Destructor',
      'Impulsor w/Shield Dome': 'Impulsor',
      'Astraeus Super Heavy Tank': 'Astraeus',
      'Initiates': 'Crusader Squad',
    } },
    { id: '3742089563', title: 'The Black Templars some models and datasheets (W.I.P)', fix: {
      'Desolator w/ Superkrak Rocket Launcher': 'Desolation Squad',
      'Initiates': 'Crusader Squad',
      'Terminator Chaplain': 'Chaplain in Terminator Armour',
      'Predator Las-HvyBolter': 'Predator Annihilator',
      'Predator Autocannon-Hvybolter': 'Predator Destructor',
    } },
  ],
  'blood-angels': [
    { id: '3284922638', title: "Seaborne's Blood Angels Collection", fix: {
      'Astorath the Grim': 'Astorath',
      'Mephiston, the Lord of Death': 'Chief Librarian Mephiston',
      'Death company with thunder hammer on foot': 'Death Company Marines',
      'Death Company with pistol n weapon n jump pack': 'Death Company Marines with Jump Packs',
      'Primaris Death Company Intercessor': 'Death Company Marines with Bolt Rifles',
      'Invader ATV': 'Invader ATVs',
      'Impulsor w/Shield Dome': 'Impulsor',
      'Repulsor w/Gatling Cannon and Lascannons': 'Repulsor',
      'Astraeus Super Heavy Tank': 'Astraeus',
      'Dreadnought - Combat Weapon & Twin Lascannon': 'Dreadnought',
      'Gravis Captain With Master-crafted Bolt Rifle': 'Captain in Gravis Armour',
      'Death Company with pistol n weapon on foot': 'Death Company Marines',
      'Death company with thunder hammer n jump pack': 'Death Company Marines with Jump Packs',
      'Death Company - Power Axe': 'Death Company Marines',
      'Death Company - Power Sword': 'Death Company Marines',
      'Death Company - Thunder Hammer': 'Death Company Marines',
      'Death Company - Power Fist': 'Death Company Marines',
      'Death Company - Chainsword': 'Death Company Marines',
      'Death Company - Power Maul': 'Death Company Marines',
      'Death Company (jump) - Power Axe': 'Death Company Marines with Jump Packs',
      'Death Company (jump) - Power Sword': 'Death Company Marines with Jump Packs',
      'Death Company (jump) - Thunder Hammer': 'Death Company Marines with Jump Packs',
      'Death Company (jump) - Power Fist': 'Death Company Marines with Jump Packs',
      'Death Company (jump) - Chainsword': 'Death Company Marines with Jump Packs',
      'Death Company (jump) - Power Maul': 'Death Company Marines with Jump Packs',
      'Death Company Brutalis': 'Brutalis Dreadnought',
      'Death Company Redemptor': 'Redemptor Dreadnought',
      'Primaris Death Company Intercessor Sgt': 'Death Company Marines with Bolt Rifles',
    } },
    { id: '3318123602', title: 'Blood Angels ALMOST every unit and Datasheet 10E', fix: {
      'Astorath the Grim': 'Astorath',
      'Death company with thunder hammer on foot': 'Death Company Marines',
      'Death Company with pistol n weapon n jump pack': 'Death Company Marines with Jump Packs',
      'Invader ATV': 'Invader ATVs',
      'Dreadnought - Combat Weapon & Twin Lascannon': 'Dreadnought',
      'Gravis Captain With Master-crafted Bolt Rifle': 'Captain in Gravis Armour',
      'Chaplain in Terminator': 'Chaplain in Terminator Armour',
    } },
  ],
  'chaos-daemons': [
    { id: '3342492778', title: 'The Chaos Daemons 10e ALL MODELS AND DATASHEETS PRE CODEX', fix: {
      'Daemons Of Khorne Bloodthirster': 'Bloodthirster',
      'Chaos Daemons of Tzeentch: The Changeling. Photoscan 2022-05-14. ~15k vertices in 2 parts. 2k texture. 40mm base.': 'The Changeling',
      'Daemonette Icon Bearer': 'Daemonettes',
    } },
  ],
  'chaos-knights': [
    { id: '3717879057', title: 'The Chaos Knights 10e ALL MODELS AND MOST OF THE DATASHEETS POST CODEX' },
  ],
  'chaos-space-marines': [
    { id: '3292171160', title: "Seaborne's Chaos Space Marines Collection", fix: {
      'Chaos Space Marines': 'Legionaries',
      'Chaos space Marine Bolter': 'Legionaries',
      'Chaos space Marine Flamer': 'Legionaries',
      'Chaos space Marine Melta': 'Legionaries',
      'Chaos space Marine Plasma': 'Legionaries',
      'Chaos space Marine Icon of flame': 'Legionaries',
      'Havoc w/ Reaper Autocannon': 'Havocs',
      'Havoc Aspiring Champion': 'Havocs',
      'Rhino Bolter+havoc': 'Chaos Rhino',
      'Chaos Terminator Lord Khorne Bolter Power Axe': 'Chaos Lord in Terminator Armour',
      'Defiler w/ Twin Heavy Bolter and Havoc Missle Launcher': 'Defiler',
      'Defiler (Original Model from grav.carto on IG)': 'Defiler',
      'Predator with Autocannon-Las': 'Chaos Predator Destructor',
      'Cult Demagogue': 'Dark Commune',
      'Blessed Blade': 'Dark Commune',
      'Fellgor Ironhorn': 'Fellgor Beastmen',
      'Fellgor Warrior': 'Fellgor Beastmen',
      'Fellgor Vandal': 'Fellgor Beastmen',
      'Fellgor Gnarlscar': 'Fellgor Beastmen',
      'Fellgor Mangler': 'Fellgor Beastmen',
      'Fellgor Herd-Goad': 'Fellgor Beastmen',
      'Fellgor Shaman': 'Fellgor Beastmen',
      'Haarken Worldclaimer, Herald of the Apocalypse': 'Haarken Worldclaimer',
      'Obliterator 2 (Original Model from grav.carto on IG)': 'Obliterators',
      'Obliterator 3 (Original Model from grav.carto on IG)': 'Obliterators',
      'Abbadon the Despoiler 7/7': 'Abaddon the Despoiler',
      'Chaos Lord Terminator Combi-Plasma W/Power Maul': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Bolter W/ Power Axe': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Bolter W/ Power Sword': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Bolter W/Power Maul': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Melta W/Chainfist': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Melta W/Lightning Claw': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Melta W/Power Sword': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Melta W/Power Axe': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Melta W/Power Fist': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Plasma W/Power Sword': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Plasma W/Chainfist': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Plasma W/LightningClaw': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Plasma W/Power Fist': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Plasma W/Power Axe': 'Chaos Lord in Terminator Armour',
      'Terminator Lord': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Flamer W/Murder Sword': 'Chaos Lord in Terminator Armour',
      'Chaos Lord Terminator Combi-Flamer W/Black Mace': 'Chaos Lord in Terminator Armour',
      'Chaos Terminator Lord Tzeench Combi-Flamer sword': 'Chaos Lord in Terminator Armour',
    } },
  ],
  'dark-angels': [
    { id: '3287192283', title: "Seaborne's Dark Angels Collection", fix: {
      'Ravenwing Invader ATV': 'Invader ATVs',
      'Predator Autocannon': 'Predator Destructor',
      'Predator Las': 'Predator Annihilator',
      'Astraeus Super Heavy Tank': 'Astraeus',
      'Repulsor Executioner w/Heavy Laser Destructor': 'Repulsor Executioner',
      'Impulsor w/Shield Dome': 'Impulsor',
      'Dreadnought - Combat Weapon & Twin Lascannon': 'Dreadnought',
      'Desolation Marine w/ Super-Krak': 'Desolation Squad',
      'Captain With Relic Shield': 'Captain',
      'Interrogator-Chaplain': 'Chaplain',
      'ravenwing champion': 'Ravenwing Command Squad',
      'Ravenwing Apothecary': 'Ravenwing Command Squad',
      'Ravenwing Ancient': 'Ravenwing Command Squad',
      'Deathwing Terminator Librarian': 'Librarian in Terminator Armour',
      'Librarian Terminator 2/2 Force Sword/Stormbolter': 'Librarian in Terminator Armour',
      'Master in Terminator Armor Hammer/Shield': 'Captain in Terminator Armour',
      'Angels Of Defiance Captain': 'Captain',
      'Primaris Company Champion': 'Company Heroes',
      'Lieutenant w/ Relic Shield': 'Lieutenant',
    } },
    { id: '3318119585', title: 'Dark Angels ALMOST every unit and Datasheet 10E', fix: {
      'Desolation Marine w/ Super-Krak': 'Desolation Squad',
      'ravenwing champion': 'Ravenwing Command Squad',
      'Deathwing Terminator Librarian': 'Librarian in Terminator Armour',
      'Dark Angels Invader ATV with Assault Cannon': 'Invader ATVs',
      'Predator Las-Las': 'Predator Annihilator',
      'Dark Angels Captain in Terminator with Power Fist and Storm Bolter': 'Captain in Terminator Armour',
      'Primaris Company Champion': 'Company Heroes',
      'Lieutenant w/ Relic Shield': 'Lieutenant',
    } },
  ],
  'death-guard': [
    { id: '3241897200', title: 'The Death Guard 10e ALL MODELS AND DATASHEETS (Pre Codex)', fix: {
      'Mortarion, Daemon Primarch of Nurgle': 'Mortarion',
      'Typhus, Herald of the Plague God': 'Typhus',
      'Predator Las-Las': 'Chaos Predator Annihilator',
    } },
  ],
  'deathwatch': [
    { id: '3288736635', title: "Seaborne's Deathwatch Collection", fix: {
      'deathwatch terminators 40mm (original model not by me; just rebased and/or recolored)': 'Deathwatch Terminator Squad',
      'Deathwatch Terminator Captain': 'Captain in Terminator Armour',
      'Terminator Captain - Hammer + Storm Shield': 'Captain in Terminator Armour',
      'DW Black Shield': 'Deathwatch Veterans',
      'Black Shield SS/SB': 'Deathwatch Veterans',
      'DW Combi-flamer': 'Deathwatch Veterans',
      'DW Combi-melta': 'Deathwatch Veterans',
      'DW Combi-plasma': 'Deathwatch Veterans',
      'DW Melta': 'Deathwatch Veterans',
      'DW Heavy Bolter': 'Deathwatch Veterans',
      'DW Thunder Hammer&Stormshield': 'Deathwatch Veterans',
      'Company Champion': 'Company Heroes',
      'Riever Lieutenant': 'Lieutenant in Reiver Armour',
      'Primaris Desolation Squad Superfrag Launcher': 'Desolation Squad',
      'Dreadnought - Combat Weapon & Twin Lascannon': 'Dreadnought',
      'Deathwatch Astraeus Super Heavy Tank': 'Astraeus',
      'Repulsor Executioner w/Heavy Laser Destructor': 'Repulsor Executioner',
      'Repulsor w/Lascannons and Lastalon': 'Repulsor',
      'Impulsor w/Shield Dome': 'Impulsor',
      'Invader ATV w/Multi-melta': 'Invader ATVs',
      'inceptor with bolters, deathwatchified 40mm': 'Inceptor Squad',
    } },
  ],
  'drukhari': [
    { id: '3342382929', title: 'The Drukhari 10e ALMOST ALL MODELS AND DATASHEETS PRE CODEX', fix: {
      'Hellion w/ Splinter Pods + Hellglaive': 'Hellions',
      'Talos with Liquifier': 'Talos',
      'Wrack w/ Hex Rifle': 'Wracks',
      'Archon Blast+Husk': 'Archon',
      'Scourge w/ Splinter Cannon': 'Scourges with Heavy Weapons',
    } },
    { id: '3289817667', title: "Seaborne's Drukhari Collection", fix: {
      'drukhari 3e kabalite warriors ordinary dude, photoscanned 2022-01-03': 'Kabalite Warriors',
      'Wych w/ Hekatari Blade': 'Wyches',
      'Mandrake Nightfiend': 'Mandrakes',
      'Scourge w/ Dark Lance': 'Scourges with Heavy Weapons',
      'Scourge w/ Splinter Cannon': 'Scourges with Heavy Weapons',
    } },
  ],
  'emperors-children': [
    { id: '3434755034', title: 'Emp Children 10th playtest', fix: {
      '3/3 Terminator Champion': 'Chaos Terminators',
    } },
  ],
  'genestealer-cults': [
    { id: '3338267844', title: 'The Genestealer Cults 10e ALL MODELS AND DATASHEETS POST CODEX', fix: {
      'Goliath Rockgrinder w/ Mining Laser': 'Goliath Rockgrinder',
    } },
  ],
  'grey-knights': [
    { id: '3288676779', title: "Seaborne's Grey Knights Collection", fix: {
      'Grey Knights Terminator': 'Brotherhood Terminator Squad',
      'Purifier Justicar': 'Purifier Squad',
    } },
    { id: '1285943235', title: 'Grey Knights 8th Edition Table', fix: {
      'Techmarine Vexos': 'Brotherhood Techmarine',
      'Dreadknight 4/4': '',
      'Landraider Redeemer 4/4 (stormbolter)': '',
      'Razorback 3/3 Heavy Bolter': '',
      'Rhino 3/3': '',
      'Storm Raven 3/3 Assault Cannon': '',
      'Dreadnaught 3/3 TL-Autocannon': '',
    } },
  ],
  'imperial-knights': [
    { id: '3741579657', title: '40k Horde Mode Imperial/Chaos knights Brackets Updated' },
  ],
  'leagues-of-votann': [
    { id: '3287157623', title: "Seaborne's Leagues Of Votann Collection" },
  ],
  'necrons': [
    { id: '3287550732', title: "Seaborne's Necron Collection", fix: {
      'Technomancer (original model not by me; only rebased and/or recolored and/or kitbashed)': 'Technomancer',
      'Plasmancer (original model not by me; only rebased and/or recolored and/or kitbashed)': 'Plasmancer',
      'Szarekh on foot': 'The Silent King',
      'Starstele': 'Convergence of Dominion',
      '6/6 Destroyer Lord (Warscythe)': 'Lokhust Lord',
      '6/6 Destroyer Lord (Sword)': 'Lokhust Lord',
    } },
  ],
  'orks': [
    { id: '3226988339', title: 'Ork Compilation', fix: {
      'Mek Gun 6/6': 'Mek Gunz',
      'Smasha Gun (6/6)': 'Mek Gunz',
      'Traktor Kannon (6/6)': 'Mek Gunz',
      'Kustom Mega Kannon (6/6)': 'Mek Gunz',
      'Ork Boy': 'Boyz',
      'Rukkatrukk Squigbuggy 9/9': 'Rukkatrukk Squigbuggies',
      'Rukkatrukk Squigbuggy': 'Rukkatrukk Squigbuggies',
      'Mozrog Skragbad and Big Chompa the Great White Squig': 'Mozrog Skragbad',
    } },
    { id: '3748662789', title: 'Armageddon Orks' },
  ],
  'space-wolves': [
    { id: '3292131181', title: "Seaborne's Space Wolves Collection", fix: {
      'Captain With Relic Shield': 'Captain',
      'Hellbalsters': 'Hellblaster Squad',
      'Desolation Marine w/ Super-Krak': 'Desolation Squad',
      'Impulsor w/Shield Dome': 'Impulsor',
      'Repulsor w/Gatling Cannon and Lascannons': 'Repulsor',
      'Invader ATV': 'Invader ATVs',
      'Astraeus Super Heavy Tank': 'Astraeus',
      'Predator Autocannon': 'Predator Destructor',
      'Dreadnought - Combat Weapon & Twin Lascannon': 'Dreadnought',
      'Venerable Dreadnought w/Fenrisian great axe and Blizzard shield': 'Venerable Dreadnought',
      'Gravis Captain With Master Crafted Bolt Rifle': 'Captain in Gravis Armour',
    } },
    { id: '3364141895', title: 'The Space Wolves ALMOST every unit and Datasheet 10E', fix: {
      'Desolation Marine w/ Super-Krak': 'Desolation Squad',
      'Invader ATV': 'Invader ATVs',
      'Dreadnought - Combat Weapon & Twin Lascannon': 'Dreadnought',
      'Venerable Dreadnought w/Fenrisian great axe and Blizzard shield': 'Venerable Dreadnought',
      'Gravis Captain With Master Crafted Bolt Rifle': 'Captain in Gravis Armour',
      'Captain in Terminator': 'Captain in Terminator Armour',
      'Wolf Guard Terminator Pack Leader': 'Wolf Guard Terminators',
    } },
  ],
  'tau-empire': [
    { id: '3337613727', title: 'The Tau 10e ALMOST ALL MODELS AND DATASHEETS POST CODEX', fix: {
      'Fire Warrior Strike Team W/ Pulse Carbine': 'Strike Team',
      'Fire Warrior Breacher Team w/ Pulse Blaster': 'Breacher Team',
      "Riptide Shas'Vre / Ion Accelerator": 'Riptide Battlesuit',
      'Kill Team - XV26 Stealth Battlesuits': 'Stealth Battlesuits',
      'Stormsurge Pulse blast cannon': 'Stormsurge',
      "Piranha Shas'La / Fusion Blaster": 'Piranhas',
      'Manta 30/30 10xSeeker': 'Manta',
      'Tau AX-1-0 Tiger Shark': 'AX-1-0 Tiger Shark',
    } },
  ],
  'thousand-sons': [
    { id: '3281955137', title: "Seaborne's Thousand Sons Collection", fix: {
      'Tzaangor Shaman on Disc Tzeentch 4/4': 'Tzaangor Shaman',
      'TS Sorcerer Terminator 5/5': 'Sorcerer in Terminator Armour',
      'Sorcerer Terminator': 'Sorcerer in Terminator Armour',
      'tzaangor enlightened w/ bow': 'Tzaangor Enlightened with Fatecaster Greatbows',
      'Predator Las-Las': 'Chaos Predator Annihilator',
      'Predator Autocannon-Las': 'Chaos Predator Destructor',
    } },
    { id: '3342434054', title: 'The Thousand sons 10e ALL MODELS AND DATASHEETS PRE CODEX', fix: {
      'Predator Las-Las': 'Chaos Predator Annihilator',
      'Predator Autocannon-Las': 'Chaos Predator Destructor',
      'Tzaangor Skyfire': 'Tzaangor Enlightened with Fatecaster Greatbows',
    } },
  ],
  'tyranids': [
    { id: '3295693597', title: "Seaborne's Tyranids Collection", fix: {
      'tyrannofex with acid spray': 'Tyrannofex',
      'Tyrannofex (model from andromeda_hivefleet on IG)': 'Tyrannofex',
      'Tyranid Hive Tyrant with wings ("flyrant")': 'Winged Hive Tyrant',
      'Tyranid Hive Tyrant with wings ("flyrant") photoscan 2021-12-05, ~27k vertices, 4k texture': 'Winged Hive Tyrant',
    } },
    { id: '3328293068', title: 'The Tyranids 10e ALL MODELS AND DATASHEETS POST CODEX', fix: {
      'Tyranid Hive Tyrant with wings': 'Winged Hive Tyrant',
    } },
  ],
  'world-eaters': [
    { id: '2991741670', title: 'World Eaters 10th Edition Models & Tools Collection', fix: {
      'Eightbound Champ': 'Eightbound',
      'crimson slaughter forgefiend': 'Forgefiend',
      'Defiler Alt': 'Defiler',
      'Termie Fist': 'Chaos Terminators',
      'Termie Acursed': 'Chaos Terminators',
      'Termie Chain Fist': 'Chaos Terminators',
      'Pred Destructor': 'Chaos Predator Destructor',
    } },
  ],
};

// the Space Marine chapters use the Space Marines' datasheets
const CHAPTERS = ['black-templars', 'blood-angels', 'crimson-fists', 'dark-angels', 'deathwatch', 'imperial-fists', 'iron-hands', 'raven-guard', 'salamanders', 'space-wolves', 'ultramarines', 'white-scars'];
export const ALSO = Object.fromEntries(CHAPTERS.map(c => [c, 'adeptus-astartes']));

export const workshopLink = (id) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

/** The community items for an army (its faction id): its own first, then those of the army whose datasheets it uses. */
export function communityFor(factionId) {
  const own = COMMUNITY[factionId] ?? [], also = ALSO[factionId] ? COMMUNITY[ALSO[factionId]] ?? [] : [];
  return [...own, ...also.filter(x => !own.some(o => o.id === x.id))];
}

/**
 * The community items for the armies on a board: [{ side, army (its name), item }], one row per item, an item both
 * armies have (a mirror match) once.
 */
export function communityRows(armies) {
  const out = [];
  for (const a of armies ?? []) {
    if (!a?.id) continue;
    for (const item of communityFor(a.id)) if (!out.some(r => r.item.id === item.id)) out.push({ side: a.side, army: a.name || a.id, item });
  }
  return out;
}

/** An army's datasheet names (its faction id; a Space Marine chapter: the Space Marines'), from the app's units. */
export function armySheets(factionId, units) {
  const all = units ?? [], f = all.some(u => u.faction_id === factionId) ? factionId : (ALSO[factionId] ?? factionId);
  return [...new Set(all.filter(u => u.faction_id === f).map(u => u.name))];
}

/** An army's renamed datasheets: { "<old name>": "<its new codex datasheet>" } (the units' superseded_by). */
export function armyRenamed(factionId, units) {
  const all = units ?? [], f = all.some(u => u.faction_id === factionId) ? factionId : (ALSO[factionId] ?? factionId);
  const byId = new Map(all.filter(u => u.faction_id === f).map(u => [u.id, u]));
  return Object.fromEntries([...byId.values()].filter(u => u.superseded_by && byId.get(u.superseded_by)).map(u => [u.name, byId.get(u.superseded_by).name]));
}

/**
 * A matcher of model names to the datasheets on a board: (name, fix) => { sheet, score } | null. A name is matched
 * against all of an army's datasheets (and its units on the board) and kept only if that datasheet is on the board,
 * on that army's side: a Terminator Chaplain is not the Chaplain on Bike because that is the only Chaplain here, nor a
 * Space Marine Dreadnought the other army's Telemon; a model of a renamed datasheet (Custodian Guard) is its new one
 * (Custodian Guard Sodality). sheets: [{ name, side }] (the board's); armies: [{ side, id, sheets, renamed? }]; itemId: a community item's, matched for the armies it is offered to only. A side without its army's
 * datasheets is matched against its units on the board.
 */
export function boardMatcher(sheets, armies, itemId = null) {
  const board = sheets ?? [], onSide = (side) => board.filter(s => s.side === side).map(s => s.name);
  const pools = (armies ?? []).filter(a => a?.sheets?.length && (!itemId || communityFor(a.id).some(i => i.id === itemId)))
    .map(a => ({ side: a.side, all: [...new Set([...a.sheets, ...onSide(a.side)])], on: new Set(onSide(a.side)), renamed: a.renamed ?? {} }));
  if (!itemId || !pools.length) {
    for (const side of new Set(board.map(s => s.side))) if (!pools.some(p => p.side === side)) pools.push({ side, all: onSide(side), on: new Set(onSide(side)) });
  }
  return (name, fix = null) => {
    let best = null;
    for (const p of pools) {
      let m = matchFixed(name, p.all, fix);
      if (m && !p.on.has(m.sheet) && p.renamed?.[m.sheet]) m = { ...m, sheet: p.renamed[m.sheet] };
      if (m && p.on.has(m.sheet) && (!best || m.score > best.score)) best = m;
    }
    return best;
  };
}
