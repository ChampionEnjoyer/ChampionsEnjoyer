// Champions overrides extracted from Showdown's text.js (BattleText).
// Merge with Showdown's data/text/{moves,items,abilities}.ts for full coverage.
window.DEX_TEXT = {
  moves: {
    belch: {
      s: "Fails unless the user has eaten a Berry.",
      d: "Fails unless the user has eaten a Berry, either by eating one that was held, stealing and eating one off another Pokemon with Bug Bite or Pluck, or eating one that was thrown at it with Fling. Consuming a Berry with Natural Gift does not count for the purposes of eating one."
    },
    covet: {
      d: "If this attack was successful and the user is not holding an item, it steals the target's held item. A target with the Sticky Hold Ability does not lose its held item if it has not fainted. The target's item is not stolen if it is a Mega Stone and either the user or the target is the species that can Mega Evolve with it. Items lost to this move cannot be regained with Recycle or the Harvest Ability."
    },
    direclaw: {
      s: "30% chance to sleep, poison, or paralyze target.",
      d: "Has a 30% chance to cause the target to either fall asleep, become poisoned, or become paralyzed."
    },
    fakeout: {
      d: "Has a 100% chance to make the target flinch. This move cannot be selected unless it is the user's first turn on the field."
    },
    firstimpression: {
      d: "This move cannot be selected unless it is the user's first turn on the field."
    },
    freezedry: {
      s: "Super effective on Water.",
      d: "This move's type effectiveness against Water is changed to be super effective no matter what this move's type is."
    },
    ironhead: {
      s: "20% chance to make the target flinch.",
      d: "Has a 20% chance to make the target flinch."
    },
    knockoff: {
      d: "This move's power is multiplied by 1.5 if the target is holding an item, and the target loses its held item. A target with the Sticky Hold Ability does not lose its held item if it has not fainted. This move does not increase in power or remove the target's item if it is a Mega Stone held by the species that can Mega Evolve with it. Items lost to this move cannot be regained with Recycle or the Harvest Ability."
    },
    makeitrain: {
      s: "Lowers the user's Sp. Atk by 2. Hits foe(s).",
      d: "Lowers the user's Special Attack by 2 stages."
    },
    moonblast: {
      s: "10% chance to lower the target's Sp. Atk by 1.",
      d: "Has a 10% chance to lower the target's Special Attack by 1 stage."
    },
    ragefist: {
      s: "+50 BP/hit on user. Max 6 hits. Resets on switch-out.",
      d: "Power is equal to 50+(X*50), where X is the total number of times the user has been hit by a damaging attack during the battle, even if the user did not lose HP from the attack. X cannot be greater than 6 and resets to 0 when the user leaves the field. Each hit of a multi-hit attack is counted, but confusion damage is not counted."
    },
    saltcure: {
      s: "Deals 1/16 max HP each turn; 1/8 on Steel, Water.",
      d: "Causes damage to the target equal to 1/16 of its maximum HP (1/8 if the target is Steel or Water type), rounded down, at the end of each turn during effect. This effect ends when the target is no longer active."
    },
    stuffcheeks: {
      s: "Fails unless a Berry is held. User eats Berry, Def +2.",
      d: "Fails if the user is not holding a Berry. The user eats its Berry and raises its Defense by 2 stages. This effect is not prevented by the Klutz or Unnerve Abilities, or the effects of Embargo or Magic Room."
    },
    switcheroo: {
      d: "The user swaps its held item with the target's held item. Fails if both the user and the target have no held item, or if the user is trying to give or take a Mega Stone to or from the species that can Mega Evolve with it. The target is immune to this move if it has the Sticky Hold Ability."
    },
    thief: {
      d: "If this attack was successful and the user is not holding an item, it steals the target's held item. A target with the Sticky Hold Ability does not lose its held item if it has not fainted. The target's item is not stolen if it is a Mega Stone and either the user or the target is the species that can Mega Evolve with it. Items lost to this move cannot be regained with Recycle or the Harvest Ability."
    },
    toxicthread: {
      s: "Lowers the target's Speed by 2 and poisons it.",
      d: "Lowers the target's Speed by 2 stages and poisons it."
    },
    trick: {
      d: "The user swaps its held item with the target's held item. Fails if both the user and the target have no held item, or if the user is trying to give or take a Mega Stone to or from the species that can Mega Evolve with it. The target is immune to this move if it has the Sticky Hold Ability."
    }
  },
  items: {
    slowbronite: {
      s: "If held by a Slowbro (not Galarian Slowbro), this item allows it to Mega Evolve."
    }
  },
  abilities: {
    healer: {
      s: "50% chance this Pokemon's ally has its status cured at the end of each turn.",
      d: "50% chance this Pokemon's ally has its non-volatile status condition cured at the end of each turn."
    },
    unseenfist: {
      s: "This Pokemon's contact moves ignore a target's protection and deal 1/4 the usual damage."
    }
  }
};
