import { ContractHttpException } from "../../../libs/api/contract-http.exception.js";
import { CategoryInUseError, CategoryNameTakenError, CategoryNotFoundError } from "../domain/category.errors.js";

/** The contract's answer to a refused category command. */
export function categoryHttpError(error: CategoryNameTakenError | CategoryNotFoundError | CategoryInUseError): ContractHttpException {
  if (error instanceof CategoryNameTakenError) {
    return new ContractHttpException(409, error.code, error.message, { categoryId: error.categoryId });
  }
  if (error instanceof CategoryNotFoundError) {
    return new ContractHttpException(404, error.code, error.message);
  }
  return new ContractHttpException(409, error.code, error.message);
}
