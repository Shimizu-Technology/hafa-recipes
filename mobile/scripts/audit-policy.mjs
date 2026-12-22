const acceptedSimpleAdvisories = new Set([
  // Expo/Metro build-time image metadata parsing; app inputs do not reach it.
  'image-size:1138808',
  'image-size:1138809',
  // Expo/Metro CSS build pipeline; only trusted repository CSS is processed.
  'postcss:1117015',
  'postcss:1124252',
  'postcss:1130709',
  'postcss:1139510',
  // Build tooling and Clerk's unused wallet dependency path; app code does not
  // call UUID v3/v5/v6 with caller-controlled output buffers.
  'uuid:1119441',
]);

// All three are constrained to the reviewed, unused native Clerk wallet tree.
const STREAM_JSON_ADVISORIES = new Set([
  'stream-json:1164823',
  'stream-json:1241262',
  'stream-json:1241263',
]);
const STREAM_JSON_REVIEW_STARTED = Date.parse('2026-10-24T00:00:00Z');
export const streamJsonReviewExpiresAt = '2027-01-15T00:00:00Z';
const STREAM_JSON_REVIEW_EXPIRES = Date.parse(streamJsonReviewExpiresAt);

const reviewedStreamJsonChain = [
  ['', 'dependencies', '@clerk/expo', '^4.5.2'],
  ['node_modules/@clerk/expo', 'dependencies', '@clerk/clerk-js', '^6.29.3'],
  ['node_modules/@clerk/clerk-js', 'dependencies', '@solana/wallet-adapter-base', '0.9.27'],
  ['node_modules/@solana/wallet-adapter-base', 'peerDependencies', '@solana/web3.js', '^1.98.0'],
  ['node_modules/@solana/web3.js', 'dependencies', 'jayson', '^4.1.1'],
  ['node_modules/jayson', 'dependencies', 'stream-json', '^1.9.1'],
];

const reviewedStreamJsonPackages = {
  'node_modules/@clerk/expo': {
    version: '4.5.2',
    integrity: 'sha512-sdvcXJ9dPIaZaGTM8clxyQCwpEYuL4mSBnMoXLoOKzHPKSxeW6Y4FQqQbiT/Rr954cUKAjeFYD4oPSboP9yWog==',
  },
  'node_modules/@clerk/clerk-js': {
    version: '6.29.3',
    integrity: 'sha512-CfamNIf04jhwAMr4+tMI/ZOXj04Tep725cTrnz/Ve6PtjAFzS2XkYlOPjiBA9yfk8gYMbuI4zZeAklbs84UC8g==',
  },
  'node_modules/@solana/wallet-adapter-base': {
    version: '0.9.27',
    integrity: 'sha512-kXjeNfNFVs/NE9GPmysBRKQ/nf+foSaq3kfVSeMcO/iVgigyRmB551OjU3WyAolLG/1jeEfKLqF9fKwMCRkUqg==',
  },
  'node_modules/@solana/web3.js': {
    version: '1.98.4',
    integrity: 'sha512-vv9lfnvjUsRiq//+j5pBdXig0IQdtzA0BRZ3bXEP4KaIyF1CcaydWqgyzQgfZMNIsWNWmG+AUHwPy4AHOD6gpw==',
  },
  'node_modules/jayson': {
    version: '4.3.0',
    integrity: 'sha512-AauzHcUcqs8OBnCHOkJY280VaTiCm57AbuO7lqzcw7JapGj50BisE3xhksye4zlTSR1+1tAz67wLTl8tEH1obQ==',
  },
  'node_modules/stream-json': {
    version: '1.9.1',
    integrity: 'sha512-uWkjJ+2Nt/LO9Z/JyKZbMusL8Dkh97uUBTv3AJQ74y07lVahLY4eEFsPsE97pxYBwr8nnjMAIch5eqI0gPShyw==',
  },
};

function hasReviewedStreamJsonPath(lockfile, now) {
  const packages = lockfile?.packages;
  if (!packages || !Number.isFinite(now) || now < STREAM_JSON_REVIEW_STARTED
    || now >= STREAM_JSON_REVIEW_EXPIRES) return false;

  const metadataMatches = Object.entries(reviewedStreamJsonPackages).every(
    ([packagePath, expected]) =>
      packages[packagePath]?.version === expected.version
      && packages[packagePath]?.integrity === expected.integrity
      && !Object.keys(packages).some((candidate) =>
        candidate.endsWith(`/node_modules/${packagePath.slice('node_modules/'.length)}`)),
  );
  if (!metadataMatches) return false;

  const chainExists = reviewedStreamJsonChain.every(
    ([packagePath, dependencyKind, dependencyName, range]) =>
      ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'].every(
        (kind) => packages[packagePath]?.[kind]?.[dependencyName] === (kind === dependencyKind ? range : undefined)),
  );
  if (!chainExists) return false;

  // A deduplicated package can serve several parents. Accept it only while the
  // reviewed Clerk/Solana chain is its sole declaration in the production tree.
  const declaringPackages = Object.entries(packages)
    .filter(([, metadata]) =>
      ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'].some(
        (kind) => typeof metadata?.[kind]?.['stream-json'] === 'string',
      ))
    .map(([packagePath]) => packagePath);

  return declaringPackages.length === 1
    && declaringPackages[0] === 'node_modules/jayson';
}

// Temporary exceptions for build-tool, unused wallet and reachable Router
// advisories. These are not runtime vulnerability fixes; see ../docs/dependency-audit-review.md.
// Any changed version, integrity, declaring parent/range, duplicate install,
// or expired review fails closed and requires a fresh reachability assessment.
const BUILD_TOOL_REVIEW_STARTED = Date.parse('2026-10-24T00:00:00Z');
export const buildToolReviewExpiresAt = '2027-01-15T00:00:00Z';
const BUILD_TOOL_REVIEW_EXPIRES = Date.parse(buildToolReviewExpiresAt);
const reviewedMinimatchTree = {
  "packages": {
    "node_modules/@expo/fingerprint": {
      "version": "0.20.17",
      "integrity": "sha512-5U+UoFrrKe9CgTjWwPJpamprATtadYtMks35GeYrmYuiMGMd12M+pSmpD6BRdnuQmdNvETGnjz5nuVOFatZFKQ=="
    },
    "node_modules/glob": {
      "version": "14.0.7",
      "integrity": "sha512-ob8P0VbyEjcLG2ycNYmzYhZj65kkcN5b7tt5moGhTq3rkXtuU8MB+i0GIzPtLnSHVF2DkK4M+nQRojDvsOGVJw=="
    },
    "node_modules/glob/node_modules/minimatch": {
      "version": "11.0.10",
      "integrity": "sha512-L3/cjhQ5E6lft0VCp/2mO3Ic74RnutKy3rz7iGwp/6w1hKcO262g2rbfacFyw6eBig5OdI0nu5PpuA0/WQs9Tw=="
    },
    "node_modules/minimatch": {
      "version": "10.2.6",
      "integrity": "sha512-vpLQEs+VLCr1nU0BXS07maYoFwlDAH0gngQuuttxIwutDFEMHq2blX+8vpgxDdK3J1PwjCJiep77OitTZ4Ll1A=="
    }
  },
  "declarations": {
    "minimatch": {
      "node_modules/@expo/fingerprint": {
        "dependencies": "^10.2.6"
      },
      "node_modules/glob": {
        "dependencies": "^11.0.5"
      }
    }
  }
};

const reviewedBuildToolAdvisories = {
  "decode-uri-component:1243857": {
    "packages": {
      "node_modules/decode-uri-component": {
        "version": "0.5.0",
        "integrity": "sha512-1BiQVoK8C9gUbQU6NzAtO/tkz2qOFpEObMWpcFvhx4fYnj4Oc5yzaJN/LD36ihkVUdXyh5ZekzX+yM+ty/SrPg=="
      },
      "node_modules/query-string": {
        "version": "7.1.3",
        "integrity": "sha512-hh2WYhq4fi8+b+/2Kg9CEge4fDPvHS534aOOvOZeQ3+Vf2mCFsaFBYj0i+iXcAq6I9Vzp5fjMFBlONvayDC1qg=="
      },
      "node_modules/expo-router": {
        "version": "57.0.32",
        "integrity": "sha512-QA389CJXkan2/q+UHInmu0y0eIlop5iv86ami9h/IQrSAmOrxozZm460QVmQvxoHQzEMFo+89KeB742U9ptpvA=="
      }
    },
    "declarations": {
      "decode-uri-component": {
        "node_modules/query-string": {
          "dependencies": "^0.2.2"
        }
      },
      "query-string": {
        "node_modules/expo-router": {
          "dependencies": "^7.1.3"
        }
      }
    }
  },
  // expo-share-intent -> @expo/config-plugins -> xcode 4.0.0 -> simple-plist 1.3.1 -> plist 3.1.1
  // (GHSA-rwwr-mcmf-whxp). Expo prebuild only, on our own generated plists; plist 3.x has no
  // binary parser and no app code imports any of these. Absent from native bundles.
  "plist:1253785": {
    "packages": {
      "node_modules/plist": {
        "version": "3.1.1",
        "integrity": "sha512-ZIfcLJC+7E7FBFnDxm9MPmt7D+DidyQ26lewieO75AdhA2ayMtsJSES0iWzqJQbcVRSrTufQoy0DR94xHue0oA=="
      },
      "node_modules/simple-plist": {
        "version": "1.3.1",
        "integrity": "sha512-iMSw5i0XseMnrhtIzRb7XpQEXepa9xhWxGUojHBL43SIpQuDQkh3Wpy67ZbDzZVr6EKxvwVChnVpdl8hEVLDiw=="
      },
      "node_modules/xcode": {
        "version": "4.0.0",
        "integrity": "sha512-dDaoWzc9EP2fp9FS9PVZUkyvFxY4y1TOV9pcKaKLk++Ei/qb97XDFEVP7GnW7Osii/TzVABJ0jq2F+9/lq0TVA=="
      }
    },
    "declarations": {
      "plist": {
        "node_modules/simple-plist": {
          "dependencies": "^3.0.5"
        }
      },
      "simple-plist": {
        "node_modules/xcode": {
          "dependencies": "^1.3.1"
        }
      },
      "xcode": {
        "node_modules/@expo/config-plugins": {
          "dependencies": "^4.0.0"
        }
      }
    }
  },
  "minimatch:1244623": reviewedMinimatchTree,
  // @expo/fingerprint 0.20.17 still requires minimatch ^10.2.6 (GHSA-c859-jr93-m5j4); build-only.
  "minimatch:1251034": reviewedMinimatchTree,
  // Only viem 2.55.19 (unused Clerk wallet SDK path) still pins ws 8.21.0 (GHSA-37g9-w4hg-h9qr);
  // all other ws copies are patched (7.5.14 / 8.23.1).
  "ws:1251030": {
    "packages": {
      "node_modules/@react-native/dev-middleware": {
        "version": "0.86.3",
        "integrity": "sha512-LiEPTqTg/63bYUnrPyHLfjTDCNhA/+CUqI1+DsA9tYyewtSbULd5awsva6SgE10I+2iMhgKXS3ymkhU/kSCrGA=="
      },
      "node_modules/@solana/rpc-subscriptions-channel-websocket": {
        "version": "7.1.1",
        "integrity": "sha512-DRakQwjJsvbLDMDafMC9hM82YotUwSnrzqUDsrm6+e4YpKvzjXCyWlQ9kDJtrYeAA15sNVRpfs4L9Y7SoiWgrw=="
      },
      "node_modules/@solana/rpc-subscriptions-channel-websocket/node_modules/ws": {
        "version": "8.23.1",
        "integrity": "sha512-1rzWDSN0NOi3tpwgHsQExjWRoKUGtjCkJ2gZRaaRtzhYLboMytOI9pj9PU7yCgY37auqdd4OyLofZDbkeuZmPA=="
      },
      "node_modules/expo/node_modules/@expo/cli": {
        "version": "57.0.35",
        "integrity": "sha512-Vn2HjwHPMq0JSqaRm/67GbPpYzecfTZ/dz/O3ghpmPodpgqmCed7ubq8LWmtKEzVObKqeqOm5e+RbVpBste36w=="
      },
      "node_modules/expo/node_modules/@expo/ws-tunnel": {
        "version": "2.1.1",
        "integrity": "sha512-Nh9AS0LvKNoO7eXbXL5SSASvDHwztosEdEwCAg40fUYBn7vD/jO1v5BCNcTCIzuvj08lMvm+VBLcvYPjmv2Z9w=="
      },
      "node_modules/expo/node_modules/ws": {
        "version": "8.23.1",
        "integrity": "sha512-1rzWDSN0NOi3tpwgHsQExjWRoKUGtjCkJ2gZRaaRtzhYLboMytOI9pj9PU7yCgY37auqdd4OyLofZDbkeuZmPA=="
      },
      "node_modules/isomorphic-ws": {
        "version": "4.0.1",
        "integrity": "sha512-BhBvN2MBpWTaSHdWRb/bwdZJ1WaehQ2L1KngkCkfLUGF0mAWAT1sQUQacEmQ0jXkFw/czDXPNQSL5u2/Krsz1w=="
      },
      "node_modules/isows": {
        "version": "1.0.7",
        "integrity": "sha512-I1fSfDCZL5P0v33sVqeTDSpcstAg/N+wF5HS033mogOVIp4B+oHC7oOCsA3axAbBSGTJ8QubbNmnIRN/h8U7hg=="
      },
      "node_modules/jayson": {
        "version": "4.3.0",
        "integrity": "sha512-AauzHcUcqs8OBnCHOkJY280VaTiCm57AbuO7lqzcw7JapGj50BisE3xhksye4zlTSR1+1tAz67wLTl8tEH1obQ=="
      },
      "node_modules/metro": {
        "version": "0.84.5",
        "integrity": "sha512-r1liLkyFZMVSEMNjU1CJU5pRzs3NdkxHqXS60O25c0rCIqAR+cGk7rPydw/g0WAIKVXojIBIF45yYBPagJGcgw=="
      },
      "node_modules/react-devtools-core": {
        "version": "6.1.5",
        "integrity": "sha512-ePrwPfxAnB+7hgnEr8vpKxL9cmnp7F322t8oqcPshbIQQhDKgFDW4tjhF2wjVbdXF9O/nyuy3sQWd9JGpiLPvA=="
      },
      "node_modules/react-native": {
        "version": "0.86.3",
        "integrity": "sha512-JR5s3bM9ezud+Mw24GlNXNfthqPIKwrQgPPJcam+L97t2sKjjEavhCzBn+fyqZZRcM5+XlhYxpTxVkK7e1n38Q=="
      },
      "node_modules/rpc-websockets": {
        "version": "9.3.9",
        "integrity": "sha512-2iQDaTB4g5fDB2ihrTFSJSibCEuxaRi1q7qTW7ZO9/M5/TC+ToHA4D9/ffNLEbAoHNNrcdeP05oATNk44SKZXA=="
      },
      "node_modules/rpc-websockets/node_modules/ws": {
        "version": "8.23.1",
        "integrity": "sha512-1rzWDSN0NOi3tpwgHsQExjWRoKUGtjCkJ2gZRaaRtzhYLboMytOI9pj9PU7yCgY37auqdd4OyLofZDbkeuZmPA=="
      },
      "node_modules/@base-org/account": {
        "version": "2.0.1",
        "integrity": "sha512-tySVNx+vd6XEynZL0uvB10uKiwnAfThr8AbKTwILVG86mPbLAhEOInQIk+uDnvpTvfdUhC1Bi5T/46JvFoLZQQ=="
      },
      "node_modules/@coinbase/wallet-sdk": {
        "version": "4.3.7",
        "integrity": "sha512-z6e5XDw6EF06RqkeyEa+qD0dZ2ZbLci99vx3zwDY//XO8X7166tqKJrR2XlQnzVmtcUuJtCd5fCvr9Cu6zzX7w=="
      },
      "node_modules/viem": {
        "version": "2.55.19",
        "integrity": "sha512-4QPIX0eYPLsOBk53NKswVMkQoxuP7GlOBnB4wM6dkDokREO4QENNc3bmyPKK1PBTViXh0TPJCHLjIuU20Qi3fg=="
      },
      "node_modules/viem/node_modules/ws": {
        "version": "8.21.0",
        "integrity": "sha512-Vsp28b7DRcimFQvrqu2Wek3z1iYxDCWqHYB8Qsnk/S4RfaCQzPGPyBNuVjJV3cd6UiKtUtp6sNM77gWvzcCH+g=="
      },
      "node_modules/ws": {
        "version": "7.5.14",
        "integrity": "sha512-u9Oi2nQ8SZnTUAf6spLLKF5TyqoG3Nbbrd4ai6Sjo4P24bycDewhQqtNMIg4bFpnpH/TD4qk4IuAVhT0HIIqug=="
      }
    },
    "declarations": {
      "ws": {
        "node_modules/@react-native/dev-middleware": {
          "dependencies": "^7.5.10"
        },
        "node_modules/@solana/rpc-subscriptions-channel-websocket": {
          "dependencies": "^8.21.0"
        },
        "node_modules/expo/node_modules/@expo/cli": {
          "dependencies": "^8.12.1"
        },
        "node_modules/expo/node_modules/@expo/ws-tunnel": {
          "peerDependencies": "^8.0.0"
        },
        "node_modules/isomorphic-ws": {
          "peerDependencies": "*"
        },
        "node_modules/isows": {
          "peerDependencies": "*"
        },
        "node_modules/jayson": {
          "dependencies": "^7.5.10"
        },
        "node_modules/metro": {
          "dependencies": "^7.5.10"
        },
        "node_modules/react-devtools-core": {
          "dependencies": "^7"
        },
        "node_modules/react-native": {
          "dependencies": "^7.5.10"
        },
        "node_modules/rpc-websockets": {
          "dependencies": "^8.5.0"
        },
        "node_modules/viem": {
          "dependencies": "8.21.0"
        }
      },
      "viem": {
        "node_modules/@base-org/account": {
          "dependencies": "^2.31.7"
        },
        "node_modules/@coinbase/wallet-sdk": {
          "dependencies": "^2.27.2"
        }
      }
    }
  }
};

function hasReviewedBuildToolPath(key, lockfile, now) {
  const reviewed = reviewedBuildToolAdvisories[key];
  const packages = lockfile?.packages;
  if (!reviewed || !packages || !Number.isFinite(now)
    || now < BUILD_TOOL_REVIEW_STARTED || now >= BUILD_TOOL_REVIEW_EXPIRES) return false;

  for (const [packagePath, expected] of Object.entries(reviewed.packages)) {
    const metadata = packages[packagePath];
    if (metadata?.version !== expected.version || metadata?.integrity !== expected.integrity) return false;
    // Reject every unreviewed nested copy, including byte-identical copies.
    // Patched glob and minimatch copies are pinned individually above.
    const suffix = `/node_modules/${packagePath.slice('node_modules/'.length)}`;
    if (Object.keys(packages).some((candidate) => candidate.endsWith(suffix)
      && !Object.hasOwn(reviewed.packages, candidate))) return false;
  }

  const kinds = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'];
  for (const [dependency, expectedParents] of Object.entries(reviewed.declarations)) {
    const actualParents = Object.entries(packages).filter(([, metadata]) =>
      kinds.some((kind) => typeof metadata?.[kind]?.[dependency] === 'string'));
    if (actualParents.length !== Object.keys(expectedParents).length) return false;
    for (const [parentPath, metadata] of actualParents) {
      const expectedEdges = expectedParents[parentPath];
      if (!expectedEdges) return false;
      for (const kind of kinds) {
        if (metadata?.[kind]?.[dependency] !== expectedEdges[kind]) return false;
      }
    }
  }
  return true;
}

export const reviewedAdvisoryCount = acceptedSimpleAdvisories.size + STREAM_JSON_ADVISORIES.size + Object.keys(reviewedBuildToolAdvisories).length;

export function isAcceptedAdvisory({ packageName, source, lockfile, now = Date.now() }) {
  const key = `${packageName}:${source}`;
  if (acceptedSimpleAdvisories.has(key)) return true;
  if (Object.hasOwn(reviewedBuildToolAdvisories, key)) return hasReviewedBuildToolPath(key, lockfile, now);
  if (!STREAM_JSON_ADVISORIES.has(key)) return false;

  // Clerk bundles unused Solana wallet support in the native SDK. Håfa does
  // not expose that path, and its JSON filter receives no app or user input.
  return hasReviewedStreamJsonPath(lockfile, now);
}
