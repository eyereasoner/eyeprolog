// Native acceleration for finite all_distinct and arithmetic labeling.
// The public predicates, validation, and general fallbacks remain in clpz.pl.

import {
  ATOM, COMPOUND, NUMBER, VAR, atom, compound, deref, isDecimalInteger,
  numberTerm, properListItems, variable,
} from './term.js';

let distinctStateId = 0;
const MAX_ARITHMETIC_CHOICES = 1_000_000n;

function qualified(name, args) {
  const goal = compound(name, args);
  goal.module = 'clpz';
  return goal;
}

function conjunction(goals) {
  if (goals.length === 0) return atom('true');
  let result = goals[goals.length - 1];
  for (let index = goals.length - 2; index >= 0; index--) {
    result = compound(',', [goals[index], result]);
  }
  return result;
}

function finiteDomainRanges(domain, env) {
  const pending = [domain];
  const ranges = [];
  let size = 0n;
  while (pending.length > 0) {
    const node = deref(pending.pop(), env);
    if (node?.type !== COMPOUND) return null;
    if (node.name === 'split' && node.arity === 3) {
      pending.push(node.args[2], node.args[1]);
      continue;
    }
    if (node.name !== 'from_to' || node.arity !== 2) return null;
    const ends = node.args.map((term) => deref(term, env));
    if (ends.some((term) => term?.type !== COMPOUND || term.name !== 'n' || term.arity !== 1)) return null;
    const bounds = ends.map((term) => deref(term.args[0], env));
    if (bounds.some((bound) => bound?.type !== NUMBER || !isDecimalInteger(bound.name))) return null;
    const [lower, upper] = bounds.map((bound) => BigInt(bound.name));
    if (upper < lower || (ranges.length > 0 && lower <= ranges.at(-1)[1])) return null;
    ranges.push([lower, upper]);
    size += upper - lower + 1n;
  }
  return { ranges, size };
}

function finiteDomainValues(domain, env, output) {
  const parsed = finiteDomainRanges(domain, env);
  if (parsed == null || parsed.size > 30n) return false;
  for (const [low, high] of parsed.ranges) {
    for (let value = low; value <= high; value++) output.add(value);
  }
  return true;
}

function clpzAttributeFor(name, env) {
  const wrapper = env.getPrologAttribute(name, 'clpz', 'clpz', 1);
  const attribute = wrapper == null ? null : deref(wrapper.args[0], env);
  return attribute?.type === COMPOUND && attribute.name === 'clpz_attr' && attribute.arity === 6
    ? attribute
    : null;
}

function activeClpzPropagators(attribute, env) {
  const props = deref(attribute.args[4], env);
  if (props?.type !== COMPOUND || props.name !== 'fd_props' || props.arity !== 3) return null;
  const result = [];
  for (const list of props.args) {
    const entries = properListItems(list, env);
    if (entries == null) return null;
    for (const entry of entries) {
      const propagator = deref(entry, env);
      if (propagator?.type !== COMPOUND || propagator.name !== 'propagator' || propagator.arity !== 2) {
        return null;
      }
      const state = deref(propagator.args[1], env);
      if (state.type === ATOM && state.name === 'dead') continue;
      const constraint = deref(propagator.args[0], env);
      if (constraint?.type !== COMPOUND) return null;
      result.push(constraint);
    }
  }
  return result;
}

function allDistinctMatchingExists(domains, ground, forcedIndex = -1, forcedValue = null) {
  if (forcedIndex >= 0 && (ground.has(forcedValue) || !domains[forcedIndex].includes(forcedValue))) return false;
  const matching = new Map();
  if (forcedIndex >= 0) matching.set(forcedValue, forcedIndex);

  const augment = (variableIndex, seen) => {
    for (const value of domains[variableIndex]) {
      if (ground.has(value) || seen.has(value)) continue;
      seen.add(value);
      const previous = matching.get(value);
      if (previous == null || (previous !== forcedIndex && augment(previous, seen))) {
        matching.set(value, variableIndex);
        return true;
      }
    }
    return false;
  };

  for (let index = 0; index < domains.length; index++) {
    if (index === forcedIndex) continue;
    if (!augment(index, new Set())) return false;
  }
  return true;
}

function distinctExpansion(goal, env) {
  const members = properListItems(goal.args[0], env);
  if (members == null || members.length > 16) return null;
  const variables = [];
  const domains = [];
  const variableNames = new Set();
  const ground = new Set();
  for (const member of members) {
    const value = deref(member, env);
    if (value.type === NUMBER && isDecimalInteger(value.name)) {
      const integer = BigInt(value.name);
      if (ground.has(integer)) return atom('false');
      ground.add(integer);
      continue;
    }
    if (value.type !== VAR || variableNames.has(value.name)) return atom('false');
    const attribute = clpzAttributeFor(value.name, env);
    if (attribute == null) return null;
    const values = new Set();
    if (!finiteDomainValues(attribute.args[3], env, values) || values.size === 0 || values.size > 30) return null;
    variableNames.add(value.name);
    variables.push(value);
    domains.push([...values]);
  }
  if (!allDistinctMatchingExists(domains, ground)) return atom('false');

  const removals = [];
  for (let index = 0; index < variables.length; index++) {
    for (const value of domains[index]) {
      if (ground.has(value) || !allDistinctMatchingExists(domains, ground, index, value)) {
        removals.push([variables[index], value]);
      }
    }
  }
  if (removals.length === 0) return compound('=', [goal.args[1], goal.args[2]]);
  const goals = [];
  let state = goal.args[1];
  for (let index = 0; index < removals.length; index++) {
    const nextState = index + 1 === removals.length
      ? goal.args[2]
      : variable(`__clpz_distinct_state_${++distinctStateId}`);
    goals.push(qualified('neq_num', [removals[index][0], numberTerm(removals[index][1]), state, nextState]));
    state = nextState;
  }
  return conjunction(goals);
}

function finiteAllDistinctModel(items, env) {
  const variableNames = [];
  const variableIndexes = new Map();
  for (const item of items) {
    const value = deref(item, env);
    if (value.type === NUMBER && isDecimalInteger(value.name)) continue;
    if (value.type !== VAR || variableIndexes.has(value.name)) return null;
    variableIndexes.set(value.name, variableNames.length);
    variableNames.push(value.name);
  }
  if (variableNames.length === 0 || env._prologAttributes?.size !== variableNames.length) return null;

  const domainSets = [];
  const constraints = new Map();
  for (const name of variableNames) {
    const modules = env._prologAttributes.get(name);
    if (modules?.size !== 1 || !modules.has('clpz') || modules.get('clpz')?.size !== 1) return null;
    const attribute = clpzAttributeFor(name, env);
    if (attribute == null) return null;
    const values = new Set();
    if (!finiteDomainValues(attribute.args[3], env, values) || values.size === 0) return null;
    domainSets.push(values);
    const propagators = activeClpzPropagators(attribute, env);
    if (propagators == null) return null;
    for (const constraint of propagators) {
      if (!['pdistinct', 'pexclude'].includes(constraint.name)) return null;
      if (constraint.name !== 'pdistinct') continue;
      const members = properListItems(constraint.args[0], env);
      if (members == null) return null;
      const keyParts = [];
      const normalized = [];
      for (const member of members) {
        const value = deref(member, env);
        if (value.type === VAR) {
          const index = variableIndexes.get(value.name);
          if (index == null) return null;
          keyParts.push(`v${index}`);
          normalized.push(index);
        } else if (value.type === NUMBER && isDecimalInteger(value.name)) {
          const integer = BigInt(value.name);
          keyParts.push(`n${integer}`);
          normalized.push(integer);
        } else return null;
      }
      constraints.set(keyParts.join(','), normalized);
    }
  }
  if (constraints.size === 0) return null;
  const universe = [...new Set(domainSets.flatMap((set) => [...set]))].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  if (universe.length === 0 || universe.length > 30) return null;
  const bits = new Map(universe.map((value, index) => [value, 2 ** index]));
  const domains = domainSets.map((set) => {
    let mask = 0;
    for (const value of set) mask += bits.get(value);
    return mask;
  });
  const groups = [];
  for (const members of constraints.values()) {
    let groundMask = 0;
    const variables = [];
    const seenVariables = new Set();
    for (const member of members) {
      if (typeof member === 'number') {
        if (seenVariables.has(member)) return null;
        seenVariables.add(member);
        variables.push(member);
      } else {
        const bit = bits.get(member);
        if (bit == null || (groundMask & bit) !== 0) return null;
        groundMask |= bit;
      }
    }
    groups.push({ variables, groundMask });
  }
  return { variableNames, universe, domains, groups };
}

function bitCount(mask) {
  let count = 0;
  while (mask !== 0) {
    mask &= mask - 1;
    count++;
  }
  return count;
}

function allDistinctMaskMatchingExists(domains, group, forcedIndex = -1, forcedBit = 0) {
  if (forcedIndex >= 0 && ((domains[forcedIndex] & forcedBit) === 0 ||
      (group.groundMask & forcedBit) !== 0)) return false;
  const matching = new Map();
  if (forcedIndex >= 0) matching.set(forcedBit, forcedIndex);
  const augment = (variableIndex, seen) => {
    let remaining = domains[variableIndex] & ~group.groundMask;
    while (remaining !== 0) {
      const bit = remaining & -remaining;
      remaining &= ~bit;
      if (seen.has(bit)) continue;
      seen.add(bit);
      const previous = matching.get(bit);
      if (previous == null || (previous !== forcedIndex && augment(previous, seen))) {
        matching.set(bit, variableIndex);
        return true;
      }
    }
    return false;
  };
  for (const index of group.variables) {
    if (index === forcedIndex) continue;
    if (!augment(index, new Set())) return false;
  }
  return true;
}

function propagateAllDistinct(domains, groups) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of groups) {
      if (!allDistinctMaskMatchingExists(domains, group)) return false;
      for (const index of group.variables) {
        const domain = domains[index];
        let reduced = domain;
        let remaining = domain;
        while (remaining !== 0) {
          const bit = remaining & -remaining;
          remaining &= ~bit;
          if ((group.groundMask & bit) !== 0 ||
              !allDistinctMaskMatchingExists(domains, group, index, bit)) reduced &= ~bit;
        }
        if (reduced === 0) return false;
        if (reduced !== domain) {
          domains[index] = reduced;
          changed = true;
        }
      }
    }
  }
  return true;
}

function* finiteAllDistinctSearch(solver, model, domains, iterations) {
  if (!propagateAllDistinct(domains, model.groups)) return;
  let selected = -1;
  let selectedSize = Infinity;
  for (let index = 0; index < domains.length; index++) {
    const size = bitCount(domains[index]);
    if (size > 1 && size < selectedSize) {
      selected = index;
      selectedSize = size;
    }
  }
  if (selected < 0) {
    yield domains;
    return;
  }
  if ((++iterations.value & 1023) === 0) solver.checkMemoryLimit(true);
  const bit = domains[selected] & -domains[selected];
  const assigned = domains.slice();
  assigned[selected] = bit;
  yield* finiteAllDistinctSearch(solver, model, assigned, iterations);
  const rejected = domains.slice();
  rejected[selected] &= ~bit;
  yield* finiteAllDistinctSearch(solver, model, rejected, iterations);
}

function appendReadyConstraints(pending, known, instructions) {
  // Evaluate inputs first. Multiple constraints may compute the same output;
  // the search compares those computed values whenever the output is set.
  let added = true;
  while (added) {
    added = false;
    for (const constraint of pending) {
      const { inputs, result } = constraint;
      if (inputs.some((operand) => typeof operand === 'number' && !known.has(operand))) continue;
      instructions.push(constraint);
      if (typeof result === 'number') known.add(result);
      pending.delete(constraint);
      added = true;
    }
  }
}

// CLP(Z) propagators that only test their operands, keyed by name, with
// the relation each states (see attribute_goal_//1 in clpz.pl).
const ARITHMETIC_TESTS = {
  pgeq: { arity: 2, holds: (a, b) => a >= b },
  pneq: { arity: 2, holds: (a, b) => a !== b },
  // X #\= Y + Z
  x_neq_y_plus_z: { arity: 3, holds: (x, y, z) => x !== y + z },
  // X #=< Y + C
  x_leq_y_plus_c: { arity: 3, holds: (x, y, c) => x <= y + c },
  // abs(X - Y) #\= C
  absdiff_neq: { arity: 3, holds: (x, y, c) => (x - y < 0n ? y - x : x - y) !== c },
};

// scalar_product_{eq,neq,leq}(Cs, Vs, C): sum of Cs[i]*Vs[i] =, \= or =< C.
const SCALAR_PRODUCT_TESTS = {
  scalar_product_eq: (sum, total) => sum === total,
  scalar_product_neq: (sum, total) => sum !== total,
  scalar_product_leq: (sum, total) => sum <= total,
};

const isKnownOperand = (operand, known) => typeof operand !== 'number' || known.has(operand);

// Find a constraint that fixes the stage variable from operands that are
// already known, such as Y^2 = R or 3*Y = R. Labeling then visits only the
// values that constraint admits instead of the whole domain of the variable.
function stageSolver(pending, known, index) {
  for (const { name, left, right, result, test } of pending) {
    if (test != null || !isKnownOperand(result, known)) continue;
    if (name === 'pexp' && left === index && typeof right === 'bigint' && right > 0n) {
      return { name, result, exponent: right };
    }
    if (name !== 'pplus' && name !== 'ptimes') continue;
    for (const [self, other] of [[left, right], [right, left]]) {
      if (self !== index || other === index || !isKnownOperand(other, known)) continue;
      // A variable factor could be zero, which leaves the stage unconstrained.
      if (name === 'ptimes' && (typeof other !== 'bigint' || other === 0n)) continue;
      return { name, result, other };
    }
  }
  return null;
}

function integerRoot(value, degree) {
  // Largest r >= 0 with r^degree <= value, for value >= 0 and degree >= 1.
  if (value < 2n || degree === 1n) return value;
  let root = 1n << (BigInt(value.toString(2).length) / degree + 1n);
  for (;;) {
    const next = ((degree - 1n) * root + value / root ** (degree - 1n)) / degree;
    if (next >= root) return root;
    root = next;
  }
}

function solvedStageValues(solve, values) {
  const read = (operand) => typeof operand === 'number' ? values[operand] : operand;
  const target = read(solve.result);
  if (solve.name === 'pplus') return [target - read(solve.other)];
  if (solve.name === 'ptimes') {
    const factor = read(solve.other);
    return target % factor === 0n ? [target / factor] : [];
  }
  const { exponent } = solve;
  if (exponent % 2n === 0n) {
    if (target < 0n) return [];
    const root = integerRoot(target, exponent);
    if (root ** exponent !== target) return [];
    return root === 0n ? [0n] : [-root, root];
  }
  const magnitude = integerRoot(target < 0n ? -target : target, exponent);
  const root = target < 0n ? -magnitude : magnitude;
  return root ** exponent === target ? [root] : [];
}

function finiteArithmeticModel(items, env) {
  const attributes = env._prologAttributes;
  if (attributes == null || attributes.size === 0 || attributes.size > 64) return null;
  const names = [...attributes.keys()];
  const indexes = new Map(names.map((name, index) => [name, index]));
  const operand = (term) => {
    const value = deref(term, env);
    if (value?.type === VAR) return indexes.get(value.name);
    if (value?.type === NUMBER && isDecimalInteger(value.name)) return BigInt(value.name);
    return undefined;
  };
  const labels = items.map(operand);
  if (labels.includes(undefined)) return null;
  const order = [...new Set(labels.filter((value) => typeof value === 'number'))];

  const domains = [];
  const propagators = new Set();
  for (const [name, modules] of attributes) {
    if (modules.size !== 1 || modules.get('clpz')?.size !== 1) return null;
    const attribute = clpzAttributeFor(name, env);
    if (attribute == null) return null;
    const domain = finiteDomainRanges(attribute.args[3], env);
    const active = activeClpzPropagators(attribute, env);
    if (domain == null || active == null) return null;
    domains.push(domain);
    for (const constraint of active) propagators.add(constraint);
  }
  if (propagators.size === 0) return null;

  const pending = new Set();
  for (const { name, arity, args } of propagators) {
    const relation = SCALAR_PRODUCT_TESTS[name];
    if (relation != null && arity === 3) {
      // Sum of Cs[i]*Vs[i] compared with a constant, once every Vs[i] is known.
      const coefficients = properListItems(args[0], env)?.map(operand);
      const operands = properListItems(args[1], env)?.map(operand);
      const total = operand(args[2]);
      if (coefficients == null || operands == null || coefficients.length !== operands.length ||
          coefficients.some((item) => typeof item !== 'bigint') || typeof total !== 'bigint' ||
          operands.includes(undefined)) return null;
      const holds = (...values) => relation(
        values.reduce((sum, value, index) => sum + coefficients[index] * value, 0n), total);
      pending.add({ name, inputs: operands, test: holds });
      continue;
    }
    const test = ARITHMETIC_TESTS[name];
    if (test != null) {
      // A test constrains its operands without computing a value, so it can
      // run once all of them are known.
      if (arity !== test.arity) return null;
      const operands = args.map(operand);
      if (operands.includes(undefined)) return null;
      pending.add({ name, inputs: operands, test: test.holds });
      continue;
    }
    if (!((name === 'pplus' || name === 'ptimes' || name === 'pexp') && arity === 4)) return null;
    const operands = args.slice(0, 3).map(operand);
    if (operands.includes(undefined)) return null;
    const [left, right, result] = operands;
    // Only a fixed exponent >= 0 keeps X^N an ordinary integer function.
    if (name === 'pexp' && (typeof right !== 'bigint' || right < 0n)) return null;
    pending.add({ name, left, right, result, inputs: [left, right] });
  }

  // Preserve leftmost/up order. An already determined label has only one
  // possible value for this prefix, so it needs no enumeration of its own.
  const known = new Set();
  const initial = [];
  const stages = [];
  let choices = 1n;
  appendReadyConstraints(pending, known, initial);
  for (const index of order) {
    if (known.has(index)) continue;
    const solve = stageSolver(pending, known, index);
    const evenRoot = solve?.name === 'pexp' && solve.exponent % 2n === 0n;
    choices *= solve == null ? domains[index].size : evenRoot ? 2n : 1n;
    if (choices > MAX_ARITHMETIC_CHOICES) return null;
    const instructions = [];
    known.add(index);
    appendReadyConstraints(pending, known, instructions);
    stages.push({ index, instructions, solve });
  }
  if (pending.size !== 0 || known.size !== names.length) return null;
  return { names, domains, initial, stages, order };
}

function applyArithmeticConstraints(instructions, values, domains) {
  const read = (operand) => typeof operand === 'number' ? values[operand] : operand;
  for (const { name, left, right, result, inputs, test } of instructions) {
    if (test != null) {
      if (!test(...inputs.map(read))) return false;
      continue;
    }
    const a = read(left);
    const b = read(right);
    const expected = name === 'pplus' ? a + b : name === 'ptimes' ? a * b : a ** b;
    const actual = read(result);
    if (actual !== undefined) {
      if (actual !== expected) return false;
    } else {
      if (!domains[result].ranges.some(([low, high]) => low <= expected && expected <= high)) return false;
      values[result] = expected;
    }
  }
  return true;
}

function* arithmeticSearch(solver, model, values, stage, iterations) {
  if (stage === model.stages.length) {
    yield values;
    return;
  }
  const { index, instructions, solve } = model.stages[stage];
  const { ranges } = model.domains[index];
  const tryValue = function* (value) {
    if ((++iterations.value & 1023) === 0) solver.checkMemoryLimit(true);
    const next = values.slice();
    next[index] = value;
    if (applyArithmeticConstraints(instructions, next, model.domains)) {
      yield* arithmeticSearch(solver, model, next, stage + 1, iterations);
    }
  };
  if (solve != null) {
    // Candidates come in ascending order, as an upward walk of the domain would.
    for (const value of solvedStageValues(solve, values)) {
      if (ranges.some(([low, high]) => low <= value && value <= high)) yield* tryValue(value);
    }
    return;
  }
  for (const [low, high] of ranges) {
    for (let value = low; value <= high; value++) yield* tryValue(value);
  }
}

function* nativeArithmeticLabeling(solver, model, env) {
  const initial = new Array(model.names.length);
  if (!applyArithmeticConstraints(model.initial, initial, model.domains)) return;
  for (const values of arithmeticSearch(solver, model, initial, 0, { value: 0 })) {
    // Let CLP(Z) perform its ordinary attribute unifications for survivors.
    // Only the rejected prefixes bypass the propagation queue.
    const assignments = model.order.map((index) =>
      compound('=', [variable(model.names[index]), numberTerm(values[index])]));
    const next = env.clone();
    const answer = solver.runOneAnswer(conjunction(assignments), next);
    if (answer.done) continue;
    next.adopt(answer.value);
    next.setAttributeHookRunner(solver.attributeHookRunner);
    next.setOccursCheckHandler(solver.occursCheckHandler);
    yield next;
  }
}

function* nativeLabeling({ solver, goal, env }) {
  const model = goal._clpzModel;
  if (model.stages != null) {
    yield* nativeArithmeticLabeling(solver, model, env);
    return;
  }
  for (const solution of finiteAllDistinctSearch(solver, model, model.domains.slice(), { value: 0 })) {
    const next = env.clone();
    next._prologAttributes = null;
    for (let index = 0; index < model.variableNames.length; index++) {
      const valueIndex = 31 - Math.clz32(solution[index]);
      next.bind(model.variableNames[index], numberTerm(model.universe[valueIndex]));
    }
    yield next;
  }
}

function expandLabeling({ solver, goal, env }) {
  const options = properListItems(goal.args[0], env);
  const option = options?.length === 1 ? deref(options[0], env) : null;
  const items = properListItems(goal.args[1], env);
  let model = null;
  if (items != null && options?.length === 0) model = finiteArithmeticModel(items, env);
  if (items != null && option?.type === ATOM && option.name === 'ff') model = finiteAllDistinctModel(items, env);
  if (model == null) return qualified('labeling_portable', goal.args);
  solver.stats.clpz_native_labelings++;
  const native = compound('eyeprolog__clpz_labeling_native', goal.args);
  native._clpzModel = model;
  return native;
}

function expandDistinct({ solver, goal, env }) {
  const expanded = distinctExpansion(goal, env);
  if (expanded == null) return qualified('distinct_portable', goal.args);
  solver.stats.clpz_native_distinct_propagations++;
  return expanded;
}

function* unreachable() {
  throw new Error('CLP adapter expansion was not applied');
}

export const clpzHostBuiltins = {
  register(registry) {
    registry.add('eyeprolog__clpz_labeling', 2, unreachable, {
      expandGoal: expandLabeling,
      eyePrologLibrary: true,
    });
    registry.add('eyeprolog__clpz_labeling_native', 2, nativeLabeling, { eyePrologLibrary: true });
    registry.add('eyeprolog__clpz_distinct', 3, unreachable, {
      expandGoal: expandDistinct,
      eyePrologLibrary: true,
    });
  },
};
