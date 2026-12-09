// Entry for wrangler: the Worker of src/index.js plus the Durable Object that owns the cooking (src/cook.js).
// Kept apart because "cloudflare:workers" only exists in the runtime; the tests import index.js and cook.js directly.
import { DurableObject } from "cloudflare:workers";
import worker from "./index.js";
import { withCooking } from "./cook.js";

export class Cook extends withCooking(DurableObject) {}

export default worker;
