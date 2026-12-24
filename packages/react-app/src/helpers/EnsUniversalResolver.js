import { getAddress, isAddress } from "@ethersproject/address";
import { concat, hexDataSlice, hexlify, isHexString } from "@ethersproject/bytes";
import { AddressZero } from "@ethersproject/constants";
import { Contract } from "@ethersproject/contracts";
import { ensNormalize, namehash } from "@ethersproject/hash";
import { BaseProvider } from "@ethersproject/providers";
import { toUtf8Bytes } from "@ethersproject/strings";

/*
  ~ What it does? ~

  Makes ethers v5 resolve mainnet ENS names through the ENS Universal Resolver, which ENSv2 needs.
  On its own ethers v5 reads the ENS registry and the resolver directly, and only finds ENSv1 records.
  https://docs.ens.domains/web/ensv2-readiness

  ~ How can I use? ~

  import "./helpers/EnsUniversalResolver"; once, at the entrypoint

  ~ Features ~

  - Covers provider.resolveName() and provider.lookupAddress(), and names used as a transaction recipient
  - Offchain and L2 names work too, ethers follows the CCIP-Read requests
  - Other networks keep the ethers behaviour
*/

const UNIVERSAL_RESOLVER_ADDRESS = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const UNIVERSAL_RESOLVER_ABI = [
  "function resolve(bytes name, bytes data) view returns (bytes result, address resolver)",
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)",
];

const ADDR_SELECTOR = "0x3b3b57de"; // addr(bytes32)
const COIN_TYPE_ETH = 60;
const CCIP_READ = { ccipReadEnabled: true };

const { resolveName, lookupAddress } = BaseProvider.prototype;

// ENS allows labels up to 255 bytes, dnsEncode() from @ethersproject/hash stops at 63
const dnsEncodeLabel = label => {
  const bytes = toUtf8Bytes(label);
  return concat([[bytes.length], bytes]);
};
const dnsEncode = name => hexlify(concat([...ensNormalize(name).split(".").map(dnsEncodeLabel), [0]]));

const isMainnet = async provider => (await provider.getNetwork()).chainId === 1;

const getUniversalResolver = provider => new Contract(UNIVERSAL_RESOLVER_ADDRESS, UNIVERSAL_RESOLVER_ABI, provider);

BaseProvider.prototype.resolveName = async function resolveNameWithUniversalResolver(nameOrPromise) {
  const name = await nameOrPromise;

  // ethers also passes plain addresses through here, e.g. for every contract call
  if (typeof name !== "string" || isHexString(name) || isAddress(name) || !(await isMainnet(this))) {
    return resolveName.call(this, name);
  }

  try {
    const data = ADDR_SELECTOR + namehash(name).slice(2);
    const { result } = await getUniversalResolver(this).resolve(dnsEncode(name), data, CCIP_READ);
    const address = getAddress(hexDataSlice(result, 12, 32));

    return address === AddressZero ? null : address;
  } catch (e) {
    // The Universal Resolver reverts if the name has no resolver or no address
    return null;
  }
};

BaseProvider.prototype.lookupAddress = async function lookupAddressWithUniversalResolver(addressOrPromise) {
  const address = await addressOrPromise;

  if (!isAddress(address) || !(await isMainnet(this))) {
    return lookupAddress.call(this, address);
  }

  try {
    // This also checks that the name resolves back to the address
    const { primary } = await getUniversalResolver(this).reverse(getAddress(address), COIN_TYPE_ETH, CCIP_READ);

    return primary && ensNormalize(primary) === primary ? primary : null;
  } catch (e) {
    return null;
  }
};
