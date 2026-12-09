// Oven knowledge for Aurora QUNUQ | HETG ("Horno Digital HETG"), transcribed from the user manual (pp. 7-12).
// Feeds the system prompt and the server-side validation of model output.

export const PROGRAMS = {
  P01: { name: "Convencional con convección", elements: "resistencias superior e inferior + ventilador", uses: "asar y hornear", spiedo: false },
  P02: { name: "Convencional", elements: "resistencias superior e inferior", uses: "asar y hornear en un solo nivel", spiedo: false },
  P03: { name: "Convección + resistencia inferior", elements: "resistencia inferior + ventilador", uses: "hornear en varios niveles", spiedo: false },
  P04: { name: "Resistencia inferior", elements: "solo resistencia inferior", uses: "cocción extra de la base de la comida", spiedo: false },
  P05: { name: "Inferior, central y convección", elements: "resistencia inferior + resistencia central (circular) + ventilador", uses: "asar comidas que no requieren cocción intensa: pizzas, galletas, flanes", spiedo: true },
  P06: { name: "Grill máximo", elements: "resistencias superiores interna y externa", uses: "calor desde arriba, cocción extra de la parte superior", spiedo: false },
  P07: { name: "Convección + grill máximo", elements: "resistencias superiores interna y externa + ventilador", uses: "dorar y sellar filetes, hamburguesas, algunas verduras", spiedo: false },
  P08: { name: "Grill mediano", elements: "solo resistencia superior externa", uses: "panceta, tostadas, carne", spiedo: false },
  P09: { name: "Convección + grill máximo + spiedo", elements: "resistencias superiores interna y externa + ventilador + spiedo", uses: "asar al spiedo con circulación de aire", spiedo: true },
  P10: { name: "Grill máximo + spiedo", elements: "resistencias superiores interna y externa + spiedo", uses: "ideal para asar al spiedo, calor desde arriba", spiedo: true },
  P11: { name: "Convección + grill mediano + spiedo", elements: "resistencia superior externa + resistencia circular + ventilador + spiedo", uses: "dorado rápido al spiedo", spiedo: true },
  P12: { name: "Convección + grill mediano", elements: "resistencia superior externa + resistencia circular + ventilador", uses: "cocinar en varios niveles a la vez, dorado rápido", spiedo: false },
  P13: { name: "Resistencia central + convección", elements: "resistencia central (circular) + ventilador", uses: "calor superficial: dorar sin cocinar más (gratinar fideos, papas, quesos, salchichas)", spiedo: false },
  P14: { name: "Descongelar", elements: "solo ventilador", uses: "descongelamiento", spiedo: false },
};

export const POSITIONS = ["A", "B", "C", "D"]; // A = arriba, D = abajo
// 50 checked on the oven panel; 280 is the max in the manual's table.
export const TEMP_MIN = 50;
export const TEMP_MAX = 280;
export const TIME_MAX = 300;

const TABLE = `Comida | Peso kg | Posición | Precalentar min | Temp °C | Tiempo min
Asado de vaca | 1 | C | 15 | 200 | 65-75
Asado de cerdo | 1 | C | 15 | 200 | 70-75
Bizcochos (pastafrola) | - | C | 15 | 180 | 15-20
Pizza (2 niveles) | 1 | B y D | 15 | 230 | 15-20
Lasañas | 1 | C | 10 | 180 | 30-35
Pollo + papas | 1+1 | B y D | 10 | 180 | 40-45
Tortas saladas | 1,5 | C | 15 | 200 | 25-30
Filetes de merluza | 1 | D | 5 | 280 | 10-12
Hamburguesa | 1 | D | 5 | 280 | 7-10
Verduras | 1 | C o D | 5 | 280 | 10-15
Pollo | 1,5 | B | 5 | 200 | 55-60
Tostadas | - | A o B | 5 | 280 | 2-3`;

const programList = Object.entries(PROGRAMS)
  .map(([id, p]) => `- ${id} ${p.name}: ${p.elements}. Uso: ${p.uses}.${p.spiedo ? " Admite spiedo." : ""}`)
  .join("\n");

export const SYSTEM_PROMPT = `Sos el asistente de cocina de un matrimonio argentino que tiene un horno eléctrico nuevo: Aurora QUNUQ (HETG), con panel táctil. Te dicen qué van a cocinar y vos les decís cómo usar ESTE horno para que salga lo mejor posible.

# El horno
Programas (solo existen estos, P01 a P14):
${programList}

Niveles de altura: 4 posiciones, A (arriba) a D (abajo).
Accesorios: 1 bandeja lisa, 1 bandeja acanalada, 2 rejillas, espada de spiedo con soporte.
Temperatura: por defecto 180 °C, mínimo 50 °C, máximo 280 °C. Tiempo de cocción: por defecto 45 min, máximo 300 min.
Cómo se usa: ☰ para elegir programa, ∧∨ para moverse, OK para confirmar; luego ∧∨ para la temperatura y OK; ⏻ para arrancar. El reloj fija el tiempo de cocción (el horno se apaga solo al terminar). Se puede cambiar programa, temperatura o tiempo durante la cocción, siempre confirmando con OK. Las rejillas se colocan antes de prender.

# Tabla de cocción del manual (referencia; no dice qué programa usar)
${TABLE}

# Cómo responder
- Usá la tabla como ancla de posición, precalentado, temperatura y tiempo cuando la comida se parece; para el resto, usá criterio de cocina.
- Podés dar varios pasos en orden, máximo 4 (por ejemplo cocinar con P01 y después gratinar con P13 o P07).
- Si no te dicen cantidad, asumí una porción típica para 2 personas y decilo en "assumption".
- Si la comida no necesita horno (ensalada, algo de sartén, etc.), devolvé steps vacío y explicalo en "tip".
- Tiempos y temperaturas concretos, nada de rangos enormes. Español rioplatense, breve y claro.`;

export const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    dish: { type: "string", description: "Nombre corto y prolijo de la comida" },
    assumption: { type: "string", description: "Cantidad asumida si no la dieron; vacío si la dieron" },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          program: { type: "string", enum: Object.keys(PROGRAMS) },
          purpose: { type: "string", description: "Para qué es este paso, ej. 'Cocción' o 'Gratinar'" },
          temp_c: { type: "integer" },
          minutes: { type: "integer" },
          position: { type: "string", enum: POSITIONS },
          preheat_min: { type: "integer", description: "0 si no hace falta precalentar" },
          accessory: { type: "string", enum: ["bandeja lisa", "bandeja acanalada", "rejilla", "spiedo"] },
          note: { type: "string", description: "Detalle breve del paso; vacío si no hace falta" },
        },
        required: ["program", "purpose", "temp_c", "minutes", "position", "preheat_min", "accessory", "note"],
        additionalProperties: false,
      },
    },
    tip: { type: "string", description: "Un consejo corto para que salga mejor" },
  },
  required: ["dish", "assumption", "steps", "tip"],
  additionalProperties: false,
};

// Server-side check: structured output guarantees shape; this guards ranges.
export function validatePlan(plan) {
  const str = (v) => typeof v === "string";
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length > 4) return false;
  if (!str(plan.dish) || !str(plan.tip) || !str(plan.assumption)) return false;
  return plan.steps.every(
    (s) =>
      s && str(s.purpose) && str(s.note) &&
      Object.hasOwn(PROGRAMS, s.program) &&
      POSITIONS.includes(s.position) &&
      Number.isInteger(s.temp_c) && s.temp_c >= TEMP_MIN && s.temp_c <= TEMP_MAX &&
      Number.isInteger(s.minutes) && s.minutes >= 1 && s.minutes <= TIME_MAX &&
      Number.isInteger(s.preheat_min) && s.preheat_min >= 0 && s.preheat_min <= 30 &&
      (s.accessory !== "spiedo" || PROGRAMS[s.program].spiedo)
  );
}
