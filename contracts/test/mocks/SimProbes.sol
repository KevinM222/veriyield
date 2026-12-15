// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

contract RevertingSimProbe {
    function isForwarder(address) external pure returns (bool) {
        revert("no");
    }
}

contract ShortSimProbe {
    fallback() external {
        assembly {
            return(0, 16)
        }
    }
}

contract LongSimProbe {
    fallback() external {
        assembly {
            mstore(0, 0)
            mstore(32, 0)
            return(0, 64)
        }
    }
}

contract FallbackOnlySimProbe {
    fallback() external payable {}
}

contract TrueSimProbe {
    function isForwarder(address) external pure returns (bool) {
        return true;
    }
}

contract FalseSimProbe {
    function isForwarder(address) external pure returns (bool) {
        return false;
    }
}
