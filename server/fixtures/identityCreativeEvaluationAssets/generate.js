const path = require("node:path");
const sharp = require("sharp");

const WIDTH = 384;
const HEIGHT = 384;

function svg(body, background = "#ffffff") {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
    <rect width="384" height="384" fill="${background}"/>
    ${body}
  </svg>`;
}

const assets = {
  "bottle_front.png": svg(`
    <defs><linearGradient id="glass" x1="0" x2="1"><stop stop-color="#dff8ff" stop-opacity="0.48"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.12"/><stop offset="1" stop-color="#9ed9e8" stop-opacity="0.52"/></linearGradient><linearGradient id="metal"><stop stop-color="#777"/><stop offset="0.35" stop-color="#f6f6f6"/><stop offset="0.7" stop-color="#999"/><stop offset="1" stop-color="#ececec"/></linearGradient></defs>
    <ellipse cx="192" cy="335" rx="88" ry="17" fill="#bdd0d5" opacity="0.45"/>
    <rect x="112" y="112" width="160" height="218" rx="28" fill="url(#glass)" stroke="#6da9b7" stroke-width="5"/>
    <rect x="148" y="82" width="88" height="42" rx="10" fill="url(#metal)" stroke="#777" stroke-width="3"/>
    <rect x="169" y="54" width="46" height="34" rx="6" fill="url(#metal)"/>
    <rect x="190" y="45" width="104" height="16" rx="8" fill="url(#metal)"/>
    <rect x="141" y="192" width="102" height="70" rx="6" fill="#f8fbfc" opacity="0.9" stroke="#a8bec4"/>
    <g fill="#31515a"><rect x="158" y="207" width="68" height="7" rx="3"/><rect x="166" y="222" width="52" height="4" rx="2"/><rect x="154" y="234" width="76" height="3" rx="1"/><rect x="160" y="244" width="64" height="3" rx="1"/></g>
    <path d="M133 134v166" stroke="#fff" stroke-width="10" opacity="0.65"/>
  `),
  "device_front.png": svg(`
    <defs><linearGradient id="steel"><stop stop-color="#777"/><stop offset="0.45" stop-color="#eee"/><stop offset="1" stop-color="#888"/></linearGradient></defs>
    <ellipse cx="192" cy="344" rx="105" ry="14" fill="#b9c0c5" opacity="0.45"/>
    <path d="M159 119 Q192 95 225 119 L240 310 Q192 346 144 310 Z" fill="#343940" stroke="#121519" stroke-width="5"/>
    <circle cx="112" cy="94" r="65" fill="url(#steel)" stroke="#555" stroke-width="5"/>
    <circle cx="112" cy="94" r="39" fill="#d9e3e7" stroke="#777" stroke-width="3"/>
    <path d="M222 118 L322 72 L287 152 Z" fill="url(#steel)" stroke="#555" stroke-width="5"/>
    <path d="M148 123 L124 142 L157 172" fill="none" stroke="#767d84" stroke-width="16"/>
    <path d="M225 126 L257 145 L226 174" fill="none" stroke="#767d84" stroke-width="14"/>
    <circle cx="192" cy="230" r="15" fill="#c88945"/><rect x="174" y="266" width="36" height="8" rx="4" fill="#90979d"/>
  `),
  "device_side.png": svg(`
    <defs><linearGradient id="steel2"><stop stop-color="#666"/><stop offset="0.5" stop-color="#f5f5f5"/><stop offset="1" stop-color="#777"/></linearGradient></defs>
    <ellipse cx="196" cy="329" rx="115" ry="15" fill="#bac2c6" opacity="0.5"/>
    <path d="M100 238 Q185 196 274 218 L290 270 Q198 307 112 286 Z" fill="#343940" stroke="#171a1e" stroke-width="5"/>
    <ellipse cx="88" cy="208" rx="58" ry="75" fill="url(#steel2)" stroke="#555" stroke-width="5"/>
    <path d="M270 220 L350 190 L318 256 Z" fill="url(#steel2)" stroke="#555" stroke-width="5"/>
    <circle cx="196" cy="247" r="13" fill="#c88945"/><path d="M168 267 Q196 278 224 263" fill="none" stroke="#858d93" stroke-width="5"/>
  `),
  "sku_set_front.png": svg(`
    <rect x="42" y="38" width="300" height="82" rx="12" fill="#f0e3c9" stroke="#9d8968" stroke-width="4"/>
    <path d="M62 83h260" stroke="#b49b71" stroke-width="5"/><circle cx="192" cy="77" r="17" fill="#fff8e9" stroke="#9d8968" stroke-width="3"/>
    <g stroke="#353535" stroke-width="4"><rect x="50" y="144" width="82" height="168" rx="24" fill="#d9903d"/><rect x="151" y="144" width="82" height="168" rx="24" fill="#94ad7e"/><rect x="252" y="144" width="82" height="168" rx="24" fill="#667784"/></g>
    <g fill="#f5f1e9"><rect x="68" y="184" width="46" height="58" rx="5"/><rect x="169" y="184" width="46" height="58" rx="5"/><rect x="270" y="184" width="46" height="58" rx="5"/></g>
    <g fill="#473d34"><rect x="78" y="202" width="26" height="5"/><rect x="179" y="202" width="26" height="5"/><rect x="280" y="202" width="26" height="5"/></g>
    <g fill="none" stroke="#bda887" stroke-width="10"><circle cx="137" cy="342" r="23"/><circle cx="247" cy="342" r="23"/></g>
  `),
  "bag_front.png": svg(`
    <defs><pattern id="grain" width="9" height="9" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#4e8986"/><circle cx="7" cy="6" r="1" fill="#235b59"/></pattern><linearGradient id="copper"><stop stop-color="#8b4d24"/><stop offset="0.5" stop-color="#f0b078"/><stop offset="1" stop-color="#8d4b22"/></linearGradient></defs>
    <ellipse cx="192" cy="326" rx="130" ry="18" fill="#bfc9c8" opacity="0.5"/>
    <path d="M74 135 L117 72 H267 L310 135 L286 308 H98 Z" fill="#176d69" stroke="#174d4b" stroke-width="6"/>
    <path d="M74 135 L192 237 L310 135" fill="none" stroke="#0f4d4a" stroke-width="7"/>
    <path d="M98 306 L192 237 L286 306" fill="url(#grain)" opacity="0.7"/>
    <rect x="158" y="181" width="68" height="29" rx="14" fill="url(#copper)" stroke="#713d20" stroke-width="3"/>
    <path d="M116 73 Q126 24 169 28 M268 73 Q258 24 215 28" fill="none" stroke="#174d4b" stroke-width="12" stroke-linecap="round"/>
    <path d="M143 257h98" stroke="#b8ddda" stroke-width="3" opacity="0.45"/>
  `),
  "style_editorial.png": svg(`
    <rect x="36" y="44" width="184" height="280" fill="#eee5d8"/>
    <rect x="235" y="44" width="112" height="112" fill="#1f2528"/>
    <circle cx="276" cy="252" r="72" fill="#c97555"/>
    <path d="M60 88h128M60 112h92M60 280h138" stroke="#333" stroke-width="7"/>
    <path d="M244 72l74 58M253 134l70-61" stroke="#f2eee7" stroke-width="5"/>
    <rect x="224" y="206" width="22" height="118" fill="#f9f6ef"/>
  `, "#f7f3ec"),
  "style_architecture.png": svg(`
    <defs><linearGradient id="wall" x1="0" y1="1"><stop stop-color="#d5d1c9"/><stop offset="1" stop-color="#f6f2ea"/></linearGradient></defs>
    <rect x="30" y="35" width="324" height="314" fill="url(#wall)" stroke="#918c83" stroke-width="4"/>
    <path d="M70 320V180a60 60 0 0 1 120 0v140M214 320V135a52 52 0 0 1 104 0v185" fill="none" stroke="#77736c" stroke-width="18"/>
    <path d="M36 270h312M36 310h312" stroke="#aaa49a" stroke-width="4"/>
    <circle cx="122" cy="180" r="24" fill="#a9c2c4"/><rect x="244" y="126" width="44" height="98" fill="#d6a46f"/>
  `, "#e9e5dd")
};

async function main() {
  for (const [name, source] of Object.entries(assets)) {
    await sharp(Buffer.from(source)).png({ compressionLevel: 9, palette: false }).toFile(path.join(__dirname, name));
  }
  console.log(JSON.stringify({ ok: true, files: Object.keys(assets), width: WIDTH, height: HEIGHT }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { HEIGHT, WIDTH, assets };
