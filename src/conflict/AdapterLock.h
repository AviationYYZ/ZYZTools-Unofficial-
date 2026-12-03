#pragma once
#include <string>
namespace ca {
inline std::wstring situAdapterLockName(unsigned long processId){
 return L"Local\\ZYZTools.Conflict.SituAdapter."+std::to_wstring(processId);
}
}
